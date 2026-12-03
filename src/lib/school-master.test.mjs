import {registerHooks} from 'node:module';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('./'))return n(s+'.ts',c);throw e;}}});
const {schoolMasterExport,masterGap,masterStudentsLayout,masterDocDescription,sanitizeSchoolMasterForArchive,masterDownloadType,masterMarkTab,masterMarkLines,isMasterMarkA1}=await import('./school-master.ts');
test('single Name-column Students headers are accepted',()=>{
 const layout=masterStudentsLayout(['Andrew ID','Name','Degree Program Track Code','95703 Database']);
 assert.equal(layout.id,0);
 assert.equal(layout.name,1);
 assert.equal(layout.track,2);
 assert.equal(layout.last,null);
});
// round 8.2: Export's highlight box starts ticked for a draft or test run and unticked for a FINAL master
test('highlightByDefault: on for a draft or test run, off for a FINAL master',async()=>{
 const {highlightByDefault}=await import('./school-master.ts');
 assert.equal(highlightByDefault('draft'),true);
 assert.equal(highlightByDefault('test'),true);
 assert.equal(highlightByDefault('final'),false);
});
const python=existsSync('.venv/bin/python')?'.venv/bin/python':existsSync('.venv/Scripts/python.exe')?'.venv/Scripts/python.exe':'python3';
// Windows: the child prints in its console encoding unless told otherwise, which mangles the U+00B7 in the workbook
// description this file compares. UTF-8 on both sides keeps the check meaningful off CI.
process.env.PYTHONIOENCODING='utf-8';
process.env.PYTHONUTF8='1';
test('school export preserves names, formula, formatting and all other archive parts',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database','0 units\\n95871\\nBIDA Seminar'])
s.append(['s0000001','Chen','Alex','MISMBI','A','EXEMPT']);s.append(['s0000002','Chen','Alex','MISMBI','B','95871 A'])
s['E2'].number_format='@';w.create_sheet('courses').append(['=1+1']);w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const assignments=[['s0000001','95-703','95-703 C',false],['s0000002','95-703','95-703 D',false],['s0000002','95-871','95-871 B',false]];
 const out=await schoolMasterExport(bytes,assignments);
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 execFileSync(python,['-c',`import zipfile,openpyxl,sys
with zipfile.ZipFile(sys.argv[1]) as a,zipfile.ZipFile(sys.argv[2]) as b:
 assert a.namelist()==b.namelist()
 # round 8: xl/workbook.xml may change too (recalculate on open), docProps/core.xml only when a mark is asked for;
 # round 8.1: xl/styles.xml only when the highlight is asked for (not here: it stays byte for byte)
 assert all(a.read(n)==b.read(n) for n in a.namelist() if n not in ('xl/worksheets/sheet1.xml','xl/workbook.xml','docProps/core.xml','xl/styles.xml'))
 assert a.read('xl/styles.xml')==b.read('xl/styles.xml')
 assert b'fullCalcOnLoad="1"' in b.read('xl/workbook.xml')
 assert a.read('docProps/core.xml')==b.read('docProps/core.xml')
w=openpyxl.load_workbook(sys.argv[2]);s=w['Students']
assert s['B2'].value==s['B3'].value=='Chen'
assert s['E2'].value=='C' and s['E3'].value=='D'
assert s['E2'].number_format=='@'
assert s['F2'].value=='EXEMPT' and s['F3'].value=='95871 B'
assert w['courses']['A1'].value=='=1+1'`,join(dir,'input.xlsx'),join(dir,'output.xlsx')]);
 const partial=await schoolMasterExport(bytes,assignments.slice(0,1));
 assert.ok(partial.gap);
 assert.match(partial.gap.message,/does not cover|unplaced|not in this run|master/i);
 assert.ok(partial.bytes.length);
 const gap=masterGap({matched:2,uncoveredMasterCells:4,extraRunPlacements:0,missingPrograms:['AIM','HCE'],unplacedCount:18,assignmentCount:17});
 assert.match(gap.message,/programs AIM, HCE not in this run/);
 assert.match(gap.message,/18 requests unplaced/);
 assert.equal(gap.href,'/review');
 await assert.rejects(schoolMasterExport(bytes,[['missing','95-703','95-703 A',false]]));
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Round 8, QA F01 (critical): a prefilled letter the run does not confirm is cleared, never left as a second placement.
test('F01: prefilled cells of students in the run are cleared when the run gives no section; outside the run they stay',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-f01-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database','95796 Stats','95791 DataMgmt'])
s.append(['x00000001','Student','Test','MISMBI','A','B',None])      # row 2: either/or option A prefilled, run places option B
s.append(['x00000002','Student','Test','MISMBI','B','A',None])      # row 3: 95703 re-sectioned, 95796 unplaced
s.append(['x00000003','Student','Test','MSPPM','A',None,None])      # row 4: program not in the run
s.append(['x00000004','Student','Test','MISMBI','EXEMPT','A',None]) # row 5: in the dataset, no rows at all
for ref in ('F2','F3','F5'): s[ref].number_format='@'
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const assignments=[['x00000001','95-703','95-703 A',false],['x00000001','95-791','95-791 C',false],['x00000002','95-703','95-703 C',false]];
 const context={
  unplaced:[['x00000002','95-796','no seat']],
  runPrograms:['MISMBI'],
  studentPrograms:{x00000001:'MISMBI',x00000002:'MISMBI',x00000003:'MSPPM',x00000004:'MISMBI'},
  placementGroups:[{id:'g1',courses:['95-796','95-791'],programs:['MISMBI']}],
  mark:{dataMode:'test',status:'draft',runNumber:3,versionNumber:2},
 };
 const out=await schoolMasterExport(bytes,assignments,undefined,context);
 assert.equal(out.placements,3);
 assert.equal(out.clearedCells,3,'F2 (sibling placed), F3 (unplaced), F5 (not required)');
 assert.equal(out.overwrittenPrefilled,1,'E3 B -> C; E2 A -> A is not a change');
 assert.ok(out.gap);
 assert.equal(out.gap.uncoveredMasterCells,1,'only the MSPPM student, outside the run');
 assert.equal(out.gap.clearedCells,3);
 assert.equal(out.gap.overwrittenPrefilled,1);
 assert.ok(out.gap.partial);
 assert.match(out.gap.message,/programs MSPPM not in this run/);
 assert.match(out.gap.message,/3 prefilled cells cleared: this run has no section there \(unplaced or not required\)/);
 assert.match(out.gap.message,/1 prefilled cell changed by this run/);
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 execFileSync(python,['-c',`import openpyxl,sys,zipfile
w=openpyxl.load_workbook(sys.argv[1]);s=w['Students']
assert s['E2'].value=='A' and s['G2'].value=='95791 C', (s['E2'].value, s['G2'].value)
assert s['F2'].value is None and s['F2'].number_format=='@', 'either/or: option A cleared, its style kept'
assert s['E3'].value=='C' and s['F3'].value is None
assert s['E4'].value=='A', 'outside the run: left as it was'
assert s['E5'].value=='EXEMPT' and s['F5'].value is None
assert w.properties.description=='TEST DATA · DRAFT · Run #3 v2', w.properties.description
assert b'fullCalcOnLoad="1"' in zipfile.ZipFile(sys.argv[1]).read('xl/workbook.xml')`,join(dir,'output.xlsx')]);
 // the either/or row ends with exactly one option filled
 const filled=['F2','G2'];
 const check=execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
print(sum(1 for r in sys.argv[2].split(',') if s[r].value))`,join(dir,'output.xlsx'),filled.join(',')],{encoding:'utf8'});
 assert.equal(check.trim(),'1');
 // a clean full run with no prefilled changes: no gap at all
 const clean=await schoolMasterExport(bytes,[['x00000003','95-703','95-703 A',false]],undefined,{runPrograms:['MSPPM'],studentPrograms:{x00000003:'MSPPM'}});
 assert.equal(clean.overwrittenPrefilled,0);
 assert.equal(clean.clearedCells,0);
 const withdrawn=await schoolMasterExport(bytes,assignments,undefined,{
  ...context, studentPrograms:{x00000001:'MISMBI',x00000002:'MISMBI',x00000004:'MISMBI'}, withdrawnStudentIds:['x00000003'],
 });
 writeFileSync(join(dir,'withdrawn.xlsx'),withdrawn.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['E4'].value is None, 'cleared the earlier placement for the withdrawn student'
assert s['A4'].value=='x00000003', 'preserved the original template row'`,join(dir,'withdrawn.xlsx')]);
 assert.equal(withdrawn.gap.uncoveredMasterCells,0);
 assert.match(withdrawn.gap.message,/or withdrawn/);
 // the filed copy: names blanked, IDs through the hash
 const filed=await sanitizeSchoolMasterForArchive(bytes,async(id)=>`h-${id}`);
 writeFileSync(join(dir,'filed.xlsx'),filed.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['A2'].value=='h-x00000001' and s['B2'].value is None and s['C2'].value is None, (s['A2'].value,s['B2'].value,s['C2'].value)
assert s['E2'].value=='A'`,join(dir,'filed.xlsx')]);
 assert.equal(filed.pairs.length,4);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('the document description marks test and draft masters; a real FINAL master carries none',()=>{
 assert.equal(masterDocDescription({dataMode:'real',status:'final',runNumber:2,versionNumber:1}),'');
 assert.equal(masterDocDescription({dataMode:'test',status:'final',runNumber:3,versionNumber:2}),'TEST DATA · Run #3 v2');
 assert.equal(masterDocDescription({dataMode:'real',status:'draft',runNumber:1,versionNumber:1}),'DRAFT · Run #1 v1');
 assert.equal(masterDocDescription({dataMode:'test',status:'draft',runNumber:3,versionNumber:2}),'TEST DATA · DRAFT · Run #3 v2');
 assert.equal(masterDocDescription(undefined),'');
 const gap=masterGap({matched:5,uncoveredMasterCells:0,extraRunPlacements:0,missingPrograms:[],unplacedCount:0,assignmentCount:5,clearedCells:2,overwrittenPrefilled:1});
 assert.ok(gap && !gap.partial);
 assert.match(gap.message,/^Download writes the 5 placements this run has\. 2 prefilled cells cleared: this run has no section there \(unplaced or not required\); 1 prefilled cell changed by this run\.$/);
 assert.equal(masterGap({matched:5,uncoveredMasterCells:0,extraRunPlacements:0,missingPrograms:[],unplacedCount:0,assignmentCount:5}),null);
});

// Review round 8, finding 1: Upload reads Exempted, Waived and Waiver as EXEMPT, so the export leaves them alone too.
test('Waived / Exempted / Waiver cells survive the export for a student in the run, and never set the column prefix',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-waived-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database','95796 Stats','95791 DataMgmt'])
s.append(['x00000001','Student','Test','MISMBI','95703 A','Waived','Waiver'])
s.append(['x00000002','Student','Test','MISMBI','95703 B','exempted ',None])
s.append(['x00000003','Student','Test','MISMBI','95703 A',None,'95791 A'])
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const context={runPrograms:['MISMBI'],studentPrograms:{x00000001:'MISMBI',x00000002:'MISMBI',x00000003:'MISMBI'}};
 const assignments=[['x00000001','95-703','95-703 A',false],['x00000002','95-703','95-703 B',false],['x00000002','95-791','95-791 B',false],['x00000003','95-703','95-703 A',false],['x00000003','95-791','95-791 A',false]];
 const out=await schoolMasterExport(bytes,assignments,undefined,context);
 assert.equal(out.clearedCells,0,'no exemption cell is cleared');
 assert.equal(out.placements,5);
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['F2'].value=='Waived' and s['G2'].value=='Waiver', (s['F2'].value, s['G2'].value)
assert s['F3'].value=='exempted ', s['F3'].value
assert s['G3'].value=='95791 B', ('the prefix comes from a section, not from Waiver', s['G3'].value)`,join(dir,'output.xlsx')]);
 // a section scheduled into a Waived cell is refused like one scheduled into EXEMPT
 await assert.rejects(schoolMasterExport(bytes,[...assignments,['x00000001','95-796','95-796 A',false]],undefined,context),/conflicts with an EXEMPT or Waived cell/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// 2026-11-20 (the one cell reader): "Exempt - passed exam" is an exemption (left alone); "exempt from 95-813" under the
// 95-703 column is not (Upload asked about it), so a section Erin's answer gave is written over it and counted.
test('an exempt cell with trailing words is left alone; a cell Upload asked about is written over and counted',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-reader-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database','95796 Stats'])
s.append(['x00000001','Student','Test','MISMBI','exempt from 95-813','Exempt - passed exam'])
s.append(['x00000002','Student','Test','MISMBI','95703 B',None])
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const context={runPrograms:['MISMBI'],studentPrograms:{x00000001:'MISMBI',x00000002:'MISMBI'}};
 const assignments=[['x00000001','95-703','95-703 A',false],['x00000002','95-703','95-703 B',false]];
 const out=await schoolMasterExport(bytes,assignments,undefined,context);
 assert.equal(out.overwrittenPrefilled,1,'the asked-about cell is a prefilled cell this run changed');
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['E2'].value=='95703 A', s['E2'].value
assert s['F2'].value=='Exempt - passed exam', s['F2'].value`,join(dir,'output.xlsx')]);
 await assert.rejects(schoolMasterExport(bytes,[...assignments,['x00000001','95-796','95-796 A',false]],undefined,context),/conflicts with an EXEMPT or Waived cell/);
 // one set holding both courses: the same cell reads as exempt from that requirement and is left alone
 const sets={...context,placementGroups:[{id:'db',courses:['95-703','95-813'],programs:[]}]};
 await assert.rejects(schoolMasterExport(bytes,assignments,undefined,sets),/conflicts with an EXEMPT or Waived cell/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Round 8.2 (F10): the tabs of a download (the last one's A1, column A and tab colour; the open and the selected tabs),
// whether its parts are the template's (argv[2]), and whether any part still holds the old mark's words.
const READ_MARK=`import openpyxl,sys,json,zipfile
w=openpyxl.load_workbook(sys.argv[1]);last=w.worksheets[-1]
z,t=zipfile.ZipFile(sys.argv[1]),zipfile.ZipFile(sys.argv[2])
blob=''.join(z.read(n).decode('utf8','replace') for n in z.namelist() if n.endswith(('.xml','.rels')))
color=last.sheet_properties.tabColor
print(json.dumps({'sheets':w.sheetnames,'active':w.active.title,'selected':[s.title for s in w.worksheets if s.sheet_view.tabSelected],
 'a1':last['A1'].value,'tabColor':color.rgb if color is not None else None,'column':[last.cell(r,1).value for r in range(1,last.max_row+1)],
 'sameNames':z.namelist()==t.namelist(),'found':[s for s in ('Run #1 v1','not the final school master') if s in blob]}))`;

// Review round 8, finding 4: a DRAFT (or Test-term) download reused as the template for the real FINAL master.
test('a real FINAL master drops the DRAFT or TEST DATA description its template carried',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-desc-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database'])
s.append(['x00000001','Student','Test','MISMBI',None])
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const assignments=[['x00000001','95-703','95-703 A',false]];
 const ctx={runPrograms:['MISMBI'],studentPrograms:{x00000001:'MISMBI'}};
 const read=(b)=>{writeFileSync(join(dir,'out.xlsx'),b);return execFileSync(python,['-c',`import openpyxl,sys
print(repr(openpyxl.load_workbook(sys.argv[1]).properties.description))`,join(dir,'out.xlsx')],{encoding:'utf8'}).trim();};
 const draft=await schoolMasterExport(bytes,assignments,undefined,{...ctx,mark:{dataMode:'test',status:'draft',runNumber:1,versionNumber:1}});
 assert.equal(read(draft.bytes),"'TEST DATA · DRAFT · Run #1 v1'");
 const fin=await schoolMasterExport(new Uint8Array(draft.bytes),assignments,undefined,{...ctx,mark:{dataMode:'real',status:'final',runNumber:2,versionNumber:1}});
 assert.equal(read(fin.bytes),'None');
 const redraft=await schoolMasterExport(new Uint8Array(draft.bytes),assignments,undefined,{...ctx,mark:{dataMode:'real',status:'draft',runNumber:2,versionNumber:3}});
 assert.equal(read(redraft.bytes),"'DRAFT · Run #2 v3'");
 // round 8.2 (F10): the mark is also a red last tab the workbook opens on; the FINAL from that download has none
 const tabs=(b)=>{writeFileSync(join(dir,'tabs.xlsx'),b);return JSON.parse(execFileSync(python,['-c',READ_MARK,join(dir,'tabs.xlsx'),join(dir,'input.xlsx')],{encoding:'utf8'}));};
 const d=tabs(draft.bytes);
 assert.equal(draft.markTab,'TEST DATA · DRAFT');
 assert.equal(draft.markSkipped,null);
 assert.deepEqual([d.sheets,d.active,d.selected],[['Students','TEST DATA · DRAFT'],'TEST DATA · DRAFT',['TEST DATA · DRAFT']],'last, open, and the only tab selected');
 assert.deepEqual([d.a1,d.tabColor],['TEST DATA · DRAFT · Run #1 v1','FFC00000'],'A1 is the description');
 assert.deepEqual(d.column.slice(1),masterMarkLines({dataMode:'test',status:'draft',runNumber:1,versionNumber:1}));
 const f=tabs(fin.bytes);
 assert.equal(fin.markTab,null);
 assert.deepEqual([f.sheets,f.active,f.selected],[['Students'],'Students',['Students']],'a real FINAL: no tab, Students open');
 assert.ok(f.sameNames,"the template's own parts and no others");
 assert.deepEqual(f.found,[],'nothing of the old mark is left in any part');
 const r=tabs(redraft.bytes);
 assert.equal(redraft.markTab,'DRAFT');
 assert.deepEqual([r.sheets,r.active,r.selected,r.a1],[['Students','DRAFT'],'DRAFT',['DRAFT'],'DRAFT · Run #2 v3'],'a new draft from a draft: exactly one tab');
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Round 8.2 (F10): the tab names, A1 and lines of the mark tab, and which A1 texts the next export takes for one.
test('8.2: the mark tab: its name is the description without the run, its A1 the description, only those A1s are taken for one',()=>{
 const modes=['synthetic','anonymized','real','test'];
 const statuses=['draft','final','test'];
 for (const dataMode of modes) for (const status of statuses) {
  const mark={dataMode,status,runNumber:12,versionNumber:3};
  const description=masterDocDescription(mark);
  const tab=masterMarkTab(mark);
  if (!description) {assert.equal(tab,'',`${dataMode} ${status}: a real FINAL master has no tab`);continue;}
  assert.equal(`${tab} · Run #12 v3`,description);
  assert.ok(tab.length<=31,`${tab}: Excel's 31 characters`);
  assert.ok(isMasterMarkA1(description),description);
  assert.ok(isMasterMarkA1(` ${description} `),'trimmed, as a re-saved cell may be');
 }
 assert.equal(masterMarkTab(undefined),'');
 assert.equal(masterMarkTab({dataMode:'synthetic',status:'test',runNumber:1,versionNumber:1}),'SYNTHETIC DEMO DATA · TEST RUN');
 for (const text of ['DRAFT','Draft','TEST DATA · DRAFT','Office notes','DRAFT · Run #1','DRAFT · Run #1 v1 (copy)','Notes · DRAFT · Run #1 v1','draft · run #1 v1','FINAL · Run #1 v1',''])
  assert.ok(!isMasterMarkA1(text),`${JSON.stringify(text)} is the office's, not a mark`);
 assert.deepEqual(masterMarkLines({dataMode:'test',status:'draft',runNumber:1,versionNumber:1}),[
  'This is a draft, not the final school master.',
  'It holds test data, not the real class.',
  "The Students tab has this run's sections. The scheduler adds this tab to every copy that is not the real final master and leaves it off that one.",
 ]);
 assert.deepEqual(masterMarkLines({dataMode:'synthetic',status:'test',runNumber:1,versionNumber:1}).slice(0,2),['This is a test run, not the final school master.','It holds made-up demo data, not the real class.']);
 assert.deepEqual(masterMarkLines({dataMode:'test',status:'final',runNumber:1,versionNumber:1}).slice(0,2),['This is not the real final school master.','It holds test data, not the real class.']);
 assert.equal(masterMarkLines({dataMode:'real',status:'draft',runNumber:1,versionNumber:1}).length,2,'real data: no data line');
});

// Review 8.2 #7: HOW_IT_WORKS said every master but the FINAL opens on a "TEST DATA · DRAFT" (or "DRAFT") tab and "the
// FINAL download comes without that tab", and CLIENT_GUIDE's list had no "TEST RUN". A FINAL on a Test term (the go-live
// rehearsal) opens on "TEST DATA", a test run on the real class on "TEST RUN". Every data mode and status, and both
// docs name each tab there is, the test and demo FINAL's too.
test('8.2 review #7: the mark tab for every data mode and status, each one named in HOW_IT_WORKS and CLIENT_GUIDE',async()=>{
 const TABS={
  real:{final:'',test:'TEST RUN',draft:'DRAFT'},
  anonymized:{final:'',test:'TEST RUN',draft:'DRAFT'},
  test:{final:'TEST DATA',test:'TEST DATA · TEST RUN',draft:'TEST DATA · DRAFT'},
  synthetic:{final:'SYNTHETIC DEMO DATA',test:'SYNTHETIC DEMO DATA · TEST RUN',draft:'SYNTHETIC DEMO DATA · DRAFT'},
 };
 const {DATA_MODE_STAMP}=await import('./types.ts');
 assert.deepEqual(Object.keys(TABS).sort(),Object.keys(DATA_MODE_STAMP).sort(),'every data mode');
 for (const [dataMode,byStatus] of Object.entries(TABS)) for (const [status,tab] of Object.entries(byStatus))
  assert.equal(masterMarkTab({dataMode,status,runNumber:1,versionNumber:1}),tab,`${dataMode} ${status}`);
 const docs=Object.fromEntries(['HOW_IT_WORKS.md','CLIENT_GUIDE.md'].map((n)=>[n,readFileSync(join(import.meta.dirname,'..','..','docs',n),'utf8').replace(/\s+/g,' ')]));
 const named=[...new Set(Object.values(TABS).flatMap((s)=>Object.values(s)).filter(Boolean))];
 for (const [name,doc] of Object.entries(docs)) for (const tab of named) assert.ok(doc.includes(`"${tab}"`),`${name} names the "${tab}" tab`);
 assert.doesNotMatch(docs['HOW_IT_WORKS.md'],/the FINAL download comes without that tab/,'not every FINAL: a test or demo FINAL has one');
 assert.match(docs['HOW_IT_WORKS.md'],/Only the real FINAL download comes without that tab; on a test or demo term even the FINAL carries one/);
 assert.match(docs['CLIENT_GUIDE.md'],/or, on the FINAL too, "TEST DATA" on a test term; .* or, on the FINAL too, "SYNTHETIC DEMO DATA" on demo data\./);
});

// Review 8.2 #8: CLIENT_GUIDE said the school master download note "ends" with the highlight sentence and, a dozen
// lines on, that it "ends" with "It opens on its “TEST DATA · DRAFT” tab." The page writes the placements, then the
// highlight sentence, then the tab sentence (`${lit}${opens}`); the guide describes the note once, in that order, in the
// page's own words with <n> and <tab> for what it fills in.
test('8.2 review #8: CLIENT_GUIDE describes the school master download note once, in the order the page writes it',()=>{
 const page=readFileSync(join(import.meta.dirname,'..','app','(app)','exports','page.tsx'),'utf8');
 const guide=readFileSync(join(import.meta.dirname,'..','..','docs','CLIENT_GUIDE.md'),'utf8').replace(/\s+/g,' ');
 const placements=page.match(/`\$\{out\.placements\} (placements downloaded in the school master layout\.)\$\{lit\}\$\{opens\}`/)?.[1];
 const short=page.match(/`\$\{out\.placements\} (placements downloaded\.) \$\{out\.gap\.message\}\$\{lit\}\$\{opens\}`/)?.[1];
 const lit=page.match(/` \$\{out\.highlighted\} changed cell\$\{out\.highlighted === 1 \? "" : "s"\} (highlighted in light yellow\.)`/)?.[1];
 const none=page.match(/\? " (No cells highlighted\.)"/)?.[1];
 const opens=page.match(/` (It opens on its “)\$\{out\.markTab\}(” tab\.)`/);
 assert.ok(placements&&short&&lit&&none&&opens,'the note builder the guide quotes');
 const quoted=[`"<n> ${placements}"`,`"<n> ${short}"`,`"<n> changed cells ${lit}"`,`"${none}"`,`"${opens[1]}<tab>${opens[2]}"`];
 const at=quoted.map((q)=>guide.indexOf(q));
 assert.ok(at.every((i)=>i>=0),`the guide quotes ${quoted.filter((_,i)=>at[i]<0).join(', ')}`);
 assert.deepEqual([...at].sort((a,b)=>a-b),at,'the placements, then the highlight sentence, then the tab sentence');
 assert.equal(guide.split('It opens on its').length-1,1,'one description of the note, not a second ending further on');
 assert.doesNotMatch(guide,/download note (then )?ends "\d+ changed cells/,'on a copy with a mark tab the highlight sentence is not the last');
 assert.match(guide,/On any copy that is not the real FINAL it then ends "It opens on its “<tab>” tab\."/);
});

// Review round 8, finding 5: a new cell copies its column's style from a section, never from a greyed EXEMPT cell.
test('a section written into a cell the template lacked does not copy the style of an EXEMPT cell',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-style-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
from openpyxl.styles import PatternFill, Font
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database','95796 Stats'])
s.append(['x00000001','Student','Test','MISMBI','EXEMPT','Waived'])
s.append(['x00000002','Student','Test','MISMBI',None,None])
s.append(['x00000003','Student','Test','MISMBI','95703 A',None])
for ref in ('E2','F2'):
 s[ref].fill=PatternFill('solid',fgColor='BFBFBF'); s[ref].font=Font(italic=True,strike=True)
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const assignments=[['x00000002','95-703','95-703 B',false],['x00000002','95-796','95-796 A',false],['x00000003','95-703','95-703 A',false]];
 const out=await schoolMasterExport(bytes,assignments,undefined,{runPrograms:['MISMBI'],studentPrograms:{x00000001:'MISMBI',x00000002:'MISMBI',x00000003:'MISMBI'}});
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['E2'].value=='EXEMPT' and s['E2'].font.strike, 'the EXEMPT cell keeps its own look'
for ref,want in (('E3','95703 B'),('F3','95796 A')):
 c=s[ref]
 assert c.value==want, (ref, c.value)
 assert not c.font.i and not c.font.strike and c.fill.fgColor.rgb!='00BFBFBF', (ref, c.font.i, c.font.strike, c.fill.fgColor.rgb)`,join(dir,'output.xlsx')]);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Review round 8, finding 3: the filed copy held the exemption tabs (names, raw IDs) and the author in docProps.
test('the filed copy is the Students tab alone: IDs hashed, names and other columns blank, no other tab or properties',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-filed-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
from openpyxl.comments import Comment
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Preferred Name','Email','Degree Program Track Code','95703 Database','Notes','Label'])
s.append(['x00000001','Zzlast','Zzfirst','Zzpref','zzmail@example.edu','MISMBI','95703 A','Zznote','=B2&", "&C2'])
s.append(['x00000002','Yylast','Yyfirst',None,None,'MISMBI','Waived',None,'=B3&", "&C3'])
s['B2'].comment=Comment('Zzcomment','Zzauthor')
ex=w.create_sheet('95703 exemptions')
ex.append(['Andrew ID','Last','First','Degree Program Track Code','exempt/placement'])
ex.append(['x00000003','Xxlast','Xxfirst','MISMBI','exempt'])
w.properties.creator='Zzcreator';w.properties.lastModifiedBy='Zzmodifier';w.properties.description='DRAFT'
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const out=await schoolMasterExport(bytes,[['x00000001','95-703','95-703 B',false]],undefined,{runPrograms:['MISMBI'],studentPrograms:{x00000001:'MISMBI',x00000002:'MISMBI'}});
 const filed=await sanitizeSchoolMasterForArchive(new Uint8Array(out.bytes),async(id)=>`h-${id}`);
 assert.deepEqual(filed.pairs,[['h-x00000001','x00000001'],['h-x00000002','x00000002']]);
 writeFileSync(join(dir,'filed.xlsx'),filed.bytes);
 execFileSync(python,['-c',`import openpyxl,sys,zipfile,zlib
z=zipfile.ZipFile(sys.argv[1])
names=z.namelist()
assert not any(n.startswith('docProps/') or 'comment' in n.lower() or 'vmlDrawing' in n for n in names), names
blob=b''.join(z.read(n) for n in names)
for word in (b'Zz',b'Yy',b'Xx',b'x00000003',b'zzmail'):
 assert word not in blob, word
w=openpyxl.load_workbook(sys.argv[1])
assert w.sheetnames==['Students'], w.sheetnames
s=w['Students']
assert [c.value for c in s[1]]==['Andrew ID','Last','First','Preferred Name','Email','Degree Program Track Code','95703 Database','Notes','Label']
for r in (2,3):
 assert all(not s.cell(r,c).value for c in (2,3,4,5,8,9)), [s.cell(r,c).value for c in range(1,10)]
assert [s['A2'].value,s['F2'].value,s['G2'].value]==['h-x00000001','MISMBI','95703 B'], [s['A2'].value,s['F2'].value,s['G2'].value]
assert [s['A3'].value,s['F3'].value,s['G3'].value]==['h-x00000002','MISMBI','Waived']`,join(dir,'filed.xlsx')]);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Review round 8, finding 7: a run that placed nobody but cleared prefilled cells does not say "as-is".
test('the notice never says the master is written as-is when prefilled cells were cleared',()=>{
 const gap=masterGap({matched:0,uncoveredMasterCells:0,extraRunPlacements:0,missingPrograms:[],unplacedCount:2,assignmentCount:0,clearedCells:4});
 assert.ok(gap);
 assert.doesNotMatch(gap.message,/as-is/);
 assert.equal(gap.message,'This run does not cover every placement in the master (2 requests unplaced). Download writes no placements from this run. Place remaining students in Review, then download again. 4 prefilled cells cleared: this run has no section there (unplaced or not required).');
 const unchanged=masterGap({matched:0,uncoveredMasterCells:0,extraRunPlacements:0,missingPrograms:[],unplacedCount:2,assignmentCount:0});
 assert.match(unchanged.message,/Download writes the master as-is \(no cells from this run matched\)\./);
});

// Round 8.1, C1 (issue #110, the owner's choice: a light highlight). The office master has every course cell as a
// styled blank; a cell the run newly fills takes the look of the column's prefilled placements (purple), else the
// most common placement look across the course columns written, never an EXEMPT cell's (red). With "Highlight what
// this run changed", new, changed and cleared cells also get a light-yellow fill on top of their own style.
const MAKE_STYLED = `import openpyxl,sys
from openpyxl.styles import PatternFill, Font, Border, Side
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database','95796 Stats','95791 DataMgmt'])
s.append(['test0001','Student 001','Test','MISMBI','95703 A','EXEMPT',None])       # row 2
s.append(['test0002','Student 002','Test','MISMBI',None,None,None])               # row 3: white blanks
s.append(['test0003','Student 003','Test','MISMBI','95703 B','95796 A',None])     # row 4: G4 absent
s.append(['test0004','Student 004','Test','MISMBI','95703 A',None,None])          # row 5: E5 cleared
s.append(['test0005','Student 005','Test','MSPPM','95703 A',None,None])           # row 6: outside the run
purple=PatternFill('solid',fgColor='FFD9D2E9'); white=PatternFill('solid',fgColor='FFFFFFFF')
for ref in ('E2','E5','E6'):
 s[ref].fill=purple; s[ref].font=Font(bold=True); s[ref].number_format='@'
s['E4'].fill=purple; s['E4'].font=Font(bold=True); s['E4'].number_format='@'; s['E4'].border=Border(left=Side(style='thin'))
s['F4'].fill=purple
s['F2'].fill=PatternFill('solid',fgColor='FFFF0000'); s['F2'].font=Font(color='FFFF0000')
for ref in ('E3','F3','G2','G3','F5','G5'):
 s[ref].fill=white
w.save(sys.argv[1])`;
const STYLED_ASSIGNMENTS = [
 ['test0001','95-703','95-703 A',false], // E2 unchanged
 ['test0001','95-791','95-791 C',false], // G2 white blank, a column with no prefilled cell: the fallback
 ['test0002','95-703','95-703 D',false], // E3 white blank: the column's purple
 ['test0002','95-796','95-796 B',false], // F3 white blank: F4's purple (not F2's red EXEMPT)
 ['test0003','95-703','95-703 C',false], // E4 changed: its own (bordered) style
 ['test0003','95-796','95-796 A',false], // F4 unchanged
 ['test0003','95-791','95-791 A',false], // G4 absent: created with the fallback
];
const STYLED_CONTEXT = {runPrograms:['MISMBI'],studentPrograms:{test0001:'MISMBI',test0002:'MISMBI',test0003:'MISMBI',test0004:'MISMBI',test0005:'MSPPM'}};
const READ_STYLED = `import openpyxl,sys,json,re,zipfile
a,b=zipfile.ZipFile(sys.argv[1]),zipfile.ZipFile(sys.argv[2])
def counts(z):
 x=z.read('xl/styles.xml').decode()
 fills=re.search(r'<fills\\b([^>]*)>(.*?)</fills>',x,re.S); xfs=re.search(r'<cellXfs\\b([^>]*)>(.*?)</cellXfs>',x,re.S)
 return {'fillsAttr':int(re.search(r'count="(\\d+)"',fills[1])[1]),'fills':len(re.findall(r'<fill>',fills[2])),
  'xfsAttr':int(re.search(r'count="(\\d+)"',xfs[1])[1]),'xfs':len(re.findall(r'<xf\\b',xfs[2]))}
sheet=b.read('xl/worksheets/sheet1.xml').decode()
style={m[0]:m[1] for m in re.findall(r'<c r="([A-Z]+\\d+)"[^>]*?\\ss="(\\d+)"',sheet)}
s=openpyxl.load_workbook(sys.argv[2])['Students']
cells={}
for r in range(2,7):
 for col in 'ABCDEFG':
  c=s[f'{col}{r}']
  cells[c.coordinate]={'v':c.value,'fill':c.fill.fgColor.rgb if c.fill.fill_type=='solid' else None,'bold':bool(c.font.b),
   'fmt':c.number_format,'border':c.border.left.style,'color':c.font.color.rgb if c.font.color is not None and c.font.color.type=='rgb' else None}
changed=[n for n in a.namelist() if a.read(n)!=b.read(n)]
print(json.dumps({'before':counts(a),'after':counts(b),'style':style,'cells':cells,'changed':changed,'names':a.namelist()==b.namelist()}))`;

test('C1: newly filled cells take the column look (else the fallback, never EXEMPT); the highlight marks new, changed and cleared cells',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-hl-'));
 try {
 execFileSync(python,['-c',MAKE_STYLED,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const out=await schoolMasterExport(bytes,STYLED_ASSIGNMENTS,undefined,{...STYLED_CONTEXT,highlight:true});
 assert.equal(out.placements,7);
 assert.equal(out.clearedCells,1,'E5');
 assert.equal(out.overwrittenPrefilled,1,'E4');
 assert.equal(out.highlighted,6,'G2, E3, F3, E4, G4 and E5');
 assert.equal(out.highlightSkipped,null);
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 const r=JSON.parse(execFileSync(python,['-c',READ_STYLED,join(dir,'input.xlsx'),join(dir,'output.xlsx')],{encoding:'utf8'}));
 const c=r.cells;
 const YELLOW='FFFFF2CC';
 // new cells: the purple base (bold, '@') plus the highlight fill
 assert.deepEqual([c.E3.v,c.E3.fill,c.E3.bold,c.E3.fmt],['95703 D',YELLOW,true,'@'],'E3: the column look');
 assert.deepEqual([c.F3.v,c.F3.fill,c.F3.bold,c.F3.color],['95796 B',YELLOW,false,null],"F3: F4's look, never F2's red EXEMPT style");
 for (const ref of ['G2','G4']) assert.deepEqual([c[ref].fill,c[ref].bold,c[ref].fmt,c[ref].border],[YELLOW,true,'@',null],`${ref}: no prefilled cell in G, so the most common placement look of the columns written`);
 assert.equal(c.G2.v,'95791 C');
 assert.equal(c.G4.v,'95791 A');
 // changed and cleared cells keep their own base (E4's border) plus the highlight
 assert.deepEqual([c.E4.v,c.E4.fill,c.E4.bold,c.E4.fmt,c.E4.border],['95703 C',YELLOW,true,'@','thin']);
 assert.deepEqual([c.E5.v,c.E5.fill,c.E5.bold,c.E5.fmt],[null,YELLOW,true,'@'],'E5 cleared: blank, its own look, highlighted');
 // unchanged cells are untouched: their style index and look
 assert.deepEqual([c.E2.v,c.E2.fill],['95703 A','FFD9D2E9']);
 assert.deepEqual([c.F2.v,c.F2.fill,c.F2.color],['EXEMPT','FFFF0000','FFFF0000']);
 assert.deepEqual([c.F4.v,c.F4.fill],['95796 A','FFD9D2E9']);
 assert.deepEqual([c.E6.v,c.E6.fill],['95703 A','FFD9D2E9'],'outside the run');
 assert.deepEqual([c.F5.v,c.F5.fill,c.G5.fill,c.G3.fill],[null,'FFFFFFFF','FFFFFFFF','FFFFFFFF'],'blanks the run did not touch');
 // nothing but F2 uses the EXEMPT style
 assert.deepEqual(Object.entries(r.style).filter(([,s])=>s===r.style.F2).map(([ref])=>ref),['F2']);
 // one fill added; per distinct base (E's purple, F4's purple, E4's bordered purple) its look again and its highlighted
 // copy (review F1: a reused download can then tell which style a copy came from)
 assert.equal(r.after.fills,r.before.fills+1);
 assert.equal(r.after.fillsAttr,r.after.fills);
 assert.equal(r.after.xfs,r.before.xfs+6);
 assert.equal(r.after.xfsAttr,r.after.xfs);
 assert.ok(r.names,'same parts, same order');
 // (openpyxl already writes fullCalcOnLoad, so xl/workbook.xml may stay as it was)
 assert.deepEqual(r.changed.filter(n=>n!=='xl/workbook.xml').sort(),['xl/styles.xml','xl/worksheets/sheet1.xml'],'every other part byte for byte');
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('C1: with the highlight off, styles.xml stays byte for byte and a newly filled blank still takes the column look',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-nohl-'));
 try {
 execFileSync(python,['-c',MAKE_STYLED,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const out=await schoolMasterExport(bytes,STYLED_ASSIGNMENTS,undefined,STYLED_CONTEXT);
 assert.equal(out.highlighted,0);
 assert.equal(out.highlightSkipped,null);
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 const r=JSON.parse(execFileSync(python,['-c',READ_STYLED,join(dir,'input.xlsx'),join(dir,'output.xlsx')],{encoding:'utf8'}));
 assert.ok(!r.changed.includes('xl/styles.xml'),'styles.xml unchanged');
 assert.deepEqual(r.after,r.before);
 const c=r.cells;
 assert.deepEqual([c.E3.v,c.E3.fill,c.E3.bold,c.E3.fmt],['95703 D','FFD9D2E9',true,'@'],'the purple look, not the white blank');
 assert.deepEqual([c.F3.fill,c.F3.color],['FFD9D2E9',null]);
 assert.deepEqual([c.G2.fill,c.G4.fill],['FFD9D2E9','FFD9D2E9']);
 assert.deepEqual([c.E4.fill,c.E4.border],['FFD9D2E9','thin'],'a changed cell keeps its own style');
 assert.deepEqual([c.E5.v,c.E5.fill],[null,'FFD9D2E9'],'a cleared cell keeps its own style');
 // every part but the sheet and the workbook (recalculate on open) is byte for byte the template's
 assert.ok(r.names);
 assert.deepEqual(r.changed.filter(n=>n!=='xl/workbook.xml'),['xl/worksheets/sheet1.xml']);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Round 8.1 review F1: a DRAFT download (highlight on) reused as the template of the FINAL starts from its cells' own
// styles. The DRAFT's yellow neither stays on cells the FINAL leaves alone nor becomes the look of a cell it fills, so
// with the box unticked nothing is yellow, and ticked only this run's changes are.
test('F1: an earlier highlighted download used as the template carries no old highlight and lends none to new cells',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-reuse-'));
 try {
 execFileSync(python,['-c',MAKE_STYLED,join(dir,'input.xlsx')]);
 const draft=await schoolMasterExport(new Uint8Array(readFileSync(join(dir,'input.xlsx'))),STYLED_ASSIGNMENTS,undefined,{...STYLED_CONTEXT,highlight:true,mark:{dataMode:'test',status:'draft',runNumber:3,versionNumber:1}});
 assert.equal(draft.highlighted,6,'the DRAFT: G2, E3, F3, E4, G4 and E5');
 writeFileSync(join(dir,'draft.xlsx'),draft.bytes);
 // the FINAL also places test0004 in 95-796: F5, a white blank the DRAFT left alone
 const finalAssignments=[...STYLED_ASSIGNMENTS,['test0004','95-796','95-796 B',false]];
 const YELLOW='FFFFF2CC';
 for (const highlight of [false,true]) {
  const out=await schoolMasterExport(new Uint8Array(draft.bytes),finalAssignments,undefined,{...STYLED_CONTEXT,highlight,mark:{dataMode:'test',status:'final',runNumber:3,versionNumber:2}});
  const path=join(dir,`final_${highlight}.xlsx`);
  writeFileSync(path,out.bytes);
  const r=JSON.parse(execFileSync(python,['-c',READ_STYLED,join(dir,'draft.xlsx'),path],{encoding:'utf8'}));
  const c=r.cells;
  const lit=Object.entries(c).filter(([,cell])=>cell.fill===YELLOW).map(([ref])=>ref).sort();
  assert.equal(out.highlighted,highlight?1:0);
  assert.deepEqual(lit,highlight?['F5']:[],`highlight ${highlight}: yellow only where this run changed a cell`);
  // the cells the DRAFT highlighted are back on their own look
  assert.deepEqual([c.E3.v,c.E3.fill,c.E3.bold,c.E3.fmt],['95703 D','FFD9D2E9',true,'@']);
  assert.deepEqual([c.F3.fill,c.G2.fill,c.G4.fill],['FFD9D2E9','FFD9D2E9','FFD9D2E9']);
  assert.deepEqual([c.E4.v,c.E4.fill,c.E4.border],['95703 C','FFD9D2E9','thin']);
  assert.deepEqual([c.E5.v,c.E5.fill],[null,'FFD9D2E9']);
  // the cell the FINAL newly fills takes F4's look (the column's placements), not the DRAFT's highlight copy
  assert.deepEqual([c.F5.v,c.F5.fill,c.F5.bold],['95796 B',highlight?YELLOW:'FFD9D2E9',false]);
  assert.deepEqual([c.F2.v,c.F2.fill],['EXEMPT','FFFF0000'],'the EXEMPT cell keeps its red');
 }
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Round 8.2 (F10): without a mark (Upload's copy, the tests above) the tabs are the template's; the filed copy of a
// marked download is still rebuilt from Students alone; Export's download note says which tab the download opens on.
test('8.2: no mark asked for leaves the tabs alone; the filed copy is still Students alone; the page note names the tab',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-tab-'));
 try {
 execFileSync(python,['-c',MAKE_STYLED,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const plain=await schoolMasterExport(bytes,STYLED_ASSIGNMENTS,undefined,STYLED_CONTEXT);
 assert.deepEqual([plain.markTab,plain.markSkipped],[null,null]);
 writeFileSync(join(dir,'plain.xlsx'),plain.bytes);
 assert.deepEqual(JSON.parse(execFileSync(python,['-c',READ_MARK,join(dir,'plain.xlsx'),join(dir,'input.xlsx')],{encoding:'utf8'})).sheets,['Students']);
 const draft=await schoolMasterExport(bytes,STYLED_ASSIGNMENTS,undefined,{...STYLED_CONTEXT,mark:{dataMode:'synthetic',status:'draft',runNumber:4,versionNumber:2}});
 assert.equal(draft.markTab,'SYNTHETIC DEMO DATA · DRAFT');
 const filed=await sanitizeSchoolMasterForArchive(new Uint8Array(draft.bytes),async(id)=>id);
 writeFileSync(join(dir,'filed.xlsx'),filed.bytes);
 const r=JSON.parse(execFileSync(python,['-c',READ_MARK,join(dir,'filed.xlsx'),join(dir,'input.xlsx')],{encoding:'utf8'}));
 assert.deepEqual(r.sheets,['Students'],'the filed copy is rebuilt from the Students tab alone');
 assert.deepEqual(r.found,[]);
 const page=readFileSync(join(import.meta.dirname,'..','app','(app)','exports','page.tsx'),'utf8');
 assert.match(page,/const opens = out\.markTab \? ` It opens on its “\$\{out\.markTab\}” tab\.` : out\.markSkipped \? ` \$\{out\.markSkipped\}` : "";/);
 assert.equal((page.match(/\$\{lit\}\$\{opens\}`/g)??[]).length,2,'both download notes end with it');
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// The engine (school_bundle) reads a master carrying the mark tab exactly as it reads the same master without it: the
// tab's A1 is no Andrew ID header and its name no courses, Students or exemptions tab.
test('8.2: a master with the mark tab converts in the engine as one without',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-engine-'));
 try {
 execFileSync(python,['-c',`import sys
from scheduler.school_synth import write_school_workbooks
write_school_workbooks(sys.argv[1], n_students=8)`,dir]);
 const master=join(dir,'Master sheet.xlsx');
 const marked=await schoolMasterExport(new Uint8Array(readFileSync(master)),[],undefined,{mark:{dataMode:'test',status:'draft',runNumber:1,versionNumber:1}});
 assert.equal(marked.markTab,'TEST DATA · DRAFT');
 writeFileSync(join(dir,'marked.xlsx'),marked.bytes);
 const r=JSON.parse(execFileSync(python,['-c',`import sys,json
from scheduler.school_bundle import load_school_bundle
def read(p):
 b=load_school_bundle(master_sheet=p)
 return {'students':b.students.to_dict('records'),'sections':b.sections.astype(str).to_dict('records'),'exemptions':b.exemptions.to_dict('records'),
  'placements':b.placements,'warnings':b.report.warnings,'errors':b.report.errors,'tabs':b.tabs_found}
print(json.dumps({'plain':read(sys.argv[1]),'marked':read(sys.argv[2])},default=str))`,master,join(dir,'marked.xlsx')],{encoding:'utf8'}));
 assert.deepEqual(r.marked.tabs.master_sheet,[...r.plain.tabs.master_sheet,'TEST DATA · DRAFT']);
 for (const key of ['students','sections','exemptions','placements','warnings','errors']) assert.deepEqual(r.marked[key],r.plain[key],key);
 assert.ok(r.plain.students.length>0);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// Round 8.1 review F3: Upload files an .xlsm Master as it came, and "Use the Master sheet filed at Upload" hands those
// bytes to the export. The download keeps every other part, so it stays macro-enabled and is saved as .xlsm.
const MAKE_XLSM = `import openpyxl,sys,zipfile
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database'])
s.append(['test0001','Student','Test','MISMBI','95703 A'])
s.append(['test0002','Student','Test','MISMBI',None])
w.save(sys.argv[1])
zin=zipfile.ZipFile(sys.argv[1]);parts={n:zin.read(n) for n in zin.namelist()};zin.close()
types=parts['[Content_Types].xml']
macro=types.replace(b'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',b'application/vnd.ms-excel.sheet.macroEnabled.main+xml')
assert macro!=types
with zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED) as z:
 for n,d in parts.items(): z.writestr(n,macro if n=='[Content_Types].xml' else d)`;
const READ_WORKBOOK_TYPE = `import zipfile,sys,re
print(re.search(r'PartName="/xl/workbook.xml" ContentType="([^"]+)"',zipfile.ZipFile(sys.argv[1]).read('[Content_Types].xml').decode())[1])`;
test('F3: a macro-enabled master is reported as such, stays macro-enabled, and downloads as .xlsm',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-xlsm-'));
 try {
 execFileSync(python,['-c',MAKE_XLSM,join(dir,'plain.xlsx'),join(dir,'master.xlsm')]);
 const assignments=[['test0001','95-703','95-703 A',false],['test0002','95-703','95-703 B',false]];
 const context={runPrograms:['MISMBI'],studentPrograms:{test0001:'MISMBI',test0002:'MISMBI'},highlight:true,mark:{dataMode:'test',status:'draft',runNumber:1,versionNumber:1}};
 const out=await schoolMasterExport(new Uint8Array(readFileSync(join(dir,'master.xlsm'))),assignments,undefined,context);
 assert.equal(out.placements,2);
 assert.equal(out.macroEnabled,true);
 writeFileSync(join(dir,'out.xlsm'),out.bytes);
 const type=execFileSync(python,['-c',READ_WORKBOOK_TYPE,join(dir,'out.xlsm')],{encoding:'utf8'}).trim();
 assert.equal(type,'application/vnd.ms-excel.sheet.macroEnabled.main+xml','the package is still macro-enabled');
 assert.equal(typeof masterDownloadType,'function');
 assert.deepEqual(masterDownloadType(out.macroEnabled),{extension:'.xlsm',contentType:'application/vnd.ms-excel.sheet.macroEnabled.12'},'so it is saved as .xlsm');
 const plain=await schoolMasterExport(new Uint8Array(readFileSync(join(dir,'plain.xlsx'))),assignments,undefined,context);
 assert.equal(plain.macroEnabled,false);
 assert.deepEqual(masterDownloadType(plain.macroEnabled),{extension:'.xlsx',contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// 2026-11-20 review: the Students tab says EXEMPT, another tab places the student, and Erin answered "Takes 95-703" on
// Upload. The run's dataset has no exemption, so the run's section is written over the cell, never refused.
test('an EXEMPT cell Erin answered "takes" on Upload is written over; one the dataset still exempts is refused',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-answered-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','95703 Database'])
s.append(['x00000001','Student','Test','MISMBI','EXEMPT'])
s.append(['x00000002','Student','Test','MISMBI','95703 B'])
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const base={runPrograms:['MISMBI'],studentPrograms:{x00000001:'MISMBI',x00000002:'MISMBI'}};
 const assignments=[['x00000001','95-703','95-703 A',false],['x00000002','95-703','95-703 B',false]];
 const out=await schoolMasterExport(bytes,assignments,undefined,{...base,exemptCourses:{x00000001:[],x00000002:[]}});
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['E2'].value=='95703 A', s['E2'].value`,join(dir,'output.xlsx')]);
 // the dataset still exempts the student (or no exemptions are given): a conflict, as before
 await assert.rejects(schoolMasterExport(bytes,assignments,undefined,{...base,exemptCourses:{x00000001:['95-703']}}),/conflicts with an EXEMPT or Waived cell/);
 await assert.rejects(schoolMasterExport(bytes,assignments,undefined,base),/conflicts with an EXEMPT or Waived cell/);
 // no section for the student: the EXEMPT cell is left alone either way
 const kept=await schoolMasterExport(bytes,assignments.slice(1),undefined,{...base,exemptCourses:{x00000001:[]}});
 writeFileSync(join(dir,'kept.xlsx'),kept.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['E2'].value=='EXEMPT', s['E2'].value`,join(dir,'kept.xlsx')]);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

// review (2026-11-21): "Exempt 90707" under the 90711 column is an exemption from 90-707, the course it names. Under
// "Just the named course" the build places the student in 90-711, so the run's section is written over that cell and
// the school-format download still works. A student the dataset exempts from 90-711 itself is still refused.
test('an exempt cell naming another course of its cell is written over by the run; one exempt from the column course is refused',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'school-master-named-'));
 try {
 execFileSync(python,['-c',`import openpyxl,sys
w=openpyxl.Workbook();s=w.active;s.title='Students'
s.append(['Andrew ID','Last','First','Degree Program Track Code','90707 Stats','90711 Stats w/R','90777 Inter Stats'])
s.append(['x00000001','Student','Test','MSPPM',None,'Exempt 90707',None])
s.append(['x00000002','Student','Test','MSPPM','90707 A',None,None])
w.save(sys.argv[1])`,join(dir,'input.xlsx')]);
 const bytes=new Uint8Array(readFileSync(join(dir,'input.xlsx')));
 const base={runPrograms:['MSPPM'],studentPrograms:{x00000001:'MSPPM',x00000002:'MSPPM'},placementGroups:[{id:'stats',courses:['90-707','90-711','90-777'],programs:['MSPPM']}]};
 const assignments=[['x00000001','90-711','90-711 A',false],['x00000002','90-707','90-707 A',false]];
 const out=await schoolMasterExport(bytes,assignments,undefined,{...base,exemptCourses:{x00000001:['90-707'],x00000002:[]}});
 assert.equal(out.placements,2);
 assert.equal(out.overwrittenPrefilled,1,'the exempt cell is a prefilled cell this run changed');
 writeFileSync(join(dir,'output.xlsx'),out.bytes);
 execFileSync(python,['-c',`import openpyxl,sys
s=openpyxl.load_workbook(sys.argv[1])['Students']
assert s['F2'].value=='90711 A', s['F2'].value
assert s['E2'].value is None, s['E2'].value
assert s['E3'].value=='90707 A', s['E3'].value`,join(dir,'output.xlsx')]);
 // the dataset exempts the student from the column's own course, or no exemptions are given: a conflict, as before
 await assert.rejects(schoolMasterExport(bytes,assignments,undefined,{...base,exemptCourses:{x00000001:['90-711'],x00000002:[]}}),/conflicts with an EXEMPT or Waived cell/);
 await assert.rejects(schoolMasterExport(bytes,assignments,undefined,base),/conflicts with an EXEMPT or Waived cell/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});

