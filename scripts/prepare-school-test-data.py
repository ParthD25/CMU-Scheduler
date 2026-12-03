"""Create an identity-only test copy; preserve all other XLSX XML bytes.

Usage: .venv/bin/python scripts/prepare-school-test-data.py SOURCE_DIR OUTPUT_DIR
Source files are never overwritten. Outputs and manifest belong outside version control.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import re
import shutil
import zipfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
FILES = ('Master sheet.xlsx', 'Conflict Sheets.xlsx', 'Curriculum map.xlsx', 'Room capacity.xlsx')

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def prepare(source: Path, destination: Path):
    if source.resolve() == destination.resolve():
        raise ValueError('Output must be a separate directory')
    destination.mkdir(parents=True, exist_ok=True)
    if any((destination / name).exists() for name in (*FILES, 'verification.json')):
        raise ValueError('Output already exists; choose a new directory')
    import openpyxl
    original = source / FILES[0]
    book = openpyxl.load_workbook(original, read_only=True, data_only=False)
    rows = list(book['Students'].iter_rows(values_only=True))
    if tuple(rows[0][:4]) != ('Andrew ID', 'Last', 'First', 'Degree Program Track Code'):
        raise ValueError('Unexpected Students headers')
    active = [(i, row) for i, row in enumerate(rows[1:], 2) if any(v is not None for v in row)]
    if any(any(v not in (None, '') for v in row[:3]) for _, row in active):
        raise ValueError('Identity columns are not empty; refusing to replace existing identities')
    # Intentional same-first, same-last and identical-full-name cases; IDs never repeat.
    names = [('Alex', 'Chen'), ('Alex', 'Patel'), ('Jordan', 'Chen'), ('Alex', 'Chen'),
             ('Taylor', 'Kim'), ('Morgan', 'Kim'), ('Sam', 'Lee'), ('Sam', 'Garcia')]
    identities = {r: (f's{i:07x}', *names[(i-1) % len(names)]) for i, (r, _) in enumerate(active, 1)}
    book.close()
    with zipfile.ZipFile(original) as zin:
        workbook = ET.fromstring(zin.read('xl/workbook.xml'))
        sheet = next(s for s in workbook.find('m:sheets', NS) if s.attrib['name'] == 'Students')
        rel_id = sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
        rels = ET.fromstring(zin.read('xl/_rels/workbook.xml.rels'))
        target = next(r.attrib['Target'] for r in rels if r.attrib['Id'] == rel_id)
        sheet_path = target.lstrip('/') if target.startswith('/') else 'xl/' + target
        xml = zin.read(sheet_path).decode('utf-8')
        changed = []
        def row_patch(match):
            block = match.group(0)
            number = int(re.search(r'\br="(\d+)"', block).group(1))
            if number not in identities:
                return block
            sid, first, last = identities[number]
            for col, value in zip('ABC', (sid, last, first)):
                ref = f'{col}{number}'
                pattern = rf'<c\b(?=[^>]*\br="{ref}")[^>]*?(?:/>|>.*?</c>)'
                existing = re.search(pattern, block, re.S)
                cell = f'<c r="{ref}" t="inlineStr"><is><t>{escape(value)}</t></is></c>'
                if existing:
                    # Preserve style and other existing cell attributes, changing only type/value.
                    attributes = re.match(r'<c\b([^>]*)', existing.group()).group(1).rstrip('/')
                    attributes = re.sub(r'\s+t="[^"]*"', '', attributes)
                    cell = f'<c{attributes} t="inlineStr"><is><t>{escape(value)}</t></is></c>'
                    block = block[:existing.start()] + cell + block[existing.end():]
                else:
                    # Insert in column order before the first subsequent cell, or before row close.
                    candidates = list(re.finditer(r'<c\b[^>]*\br="([A-Z]+)\d+"', block))
                    after = next((m.start() for m in candidates if (len(m.group(1)), m.group(1)) > (1, col)), block.index('</row>'))
                    block = block[:after] + cell + block[after:]
                changed.append(ref)
            return block
        result = re.sub(r'<row\b[^>]*>.*?</row>', row_patch, xml, flags=re.S)
        if len(changed) != len(active) * 3:
            raise ValueError('Not every identity cell was populated')
        # Strip identity cells from both streams: everything else must be byte-identical.
        def without_ids(value):
            for ref in changed:
                value = re.sub(rf'<c\b(?=[^>]*\br="{ref}")[^>]*?(?:/>|>.*?</c>)', '', value, flags=re.S)
            return value
        if without_ids(result) != without_ids(xml):
            raise ValueError('Non-identity XML changed')
        with zipfile.ZipFile(destination / FILES[0], 'x') as zout:
            zout.comment = zin.comment
            for entry in zin.infolist():
                zout.writestr(entry, result.encode('utf-8') if entry.filename == sheet_path else zin.read(entry.filename))
    with zipfile.ZipFile(original) as a, zipfile.ZipFile(destination / FILES[0]) as b:
        if a.namelist() != b.namelist():
            raise ValueError('Archive member lists differ')
        if any(a.read(n) != b.read(n) for n in a.namelist() if n != sheet_path):
            raise ValueError('Non-identity archive entries changed')
    for name in FILES[1:]:
        shutil.copy2(source / name, destination / name)
        if sha(source / name) != sha(destination / name):
            raise ValueError(f'{name} copy is not byte-identical')
    check = openpyxl.load_workbook(destination / FILES[0], read_only=True, data_only=False)
    output_rows = list(check['Students'].iter_rows(values_only=True))
    if len(output_rows) != len(rows):
        raise ValueError('Student row count changed')
    for i, (before, after) in enumerate(zip(rows, output_rows), 1):
        if before[3:] != after[3:]:
            raise ValueError(f'Non-identity columns changed on row {i}')
        if i not in identities and before != after:
            raise ValueError(f'Inactive row {i} changed')
    check.close()
    manifest = {'students': len(active), 'unique_ids': len(set(v[0] for v in identities.values())),
        'program_counts': dict(Counter(str(row[3]) for _, row in active)),
        'changed_cells': len(changed), 'changed_columns': ['Andrew ID', 'Last', 'First'],
        'non_identity_xml_identical': True, 'other_archive_entries_identical': True,
        'duplicate_full_name_groups': sum(v > 1 for v in Counter((v[1], v[2]) for v in identities.values()).values()),
        'files': {name: {'source_sha256': sha(source / name), 'test_sha256': sha(destination / name)} for name in FILES},
        'note': 'Synthetic identities only. Scheduling information is unchanged school-provided data; not an entirely synthetic dataset.'}
    (destination / 'verification.json').write_text(json.dumps(manifest, indent=2) + '\n')
    return manifest

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    print(json.dumps(prepare(args.source, args.destination), indent=2))
