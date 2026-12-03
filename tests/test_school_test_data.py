import importlib.util
from pathlib import Path
import openpyxl
import pytest

spec = importlib.util.spec_from_file_location('school_test_data', Path(__file__).parents[1] / 'scripts/prepare-school-test-data.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def test_only_blank_identity_cells_change(tmp_path):
    source, output = tmp_path / 'source', tmp_path / 'output'
    source.mkdir()
    book = openpyxl.Workbook()
    book.active.title = 'Students'
    book.active.append(['Andrew ID', 'Last', 'First', 'Degree Program Track Code', '95-703'])
    for _ in range(8):
        book.active.append([None, None, None, 'MISMBI', '=1+1'])
    book.create_sheet('courses').append(['Preserve me', 12])
    for name in module.FILES:
        book.save(source / name)
    result = module.prepare(source, output)
    assert result['students'] == result['unique_ids'] == 8
    assert result['changed_cells'] == 24
    assert result['duplicate_full_name_groups'] == 1
    with pytest.raises(ValueError, match='already exists'):
        module.prepare(source, output)
    with pytest.raises(ValueError, match='not empty'):
        module.prepare(output, tmp_path / 'refused')
