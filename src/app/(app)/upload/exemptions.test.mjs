import { registerHooks } from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c)}catch(e){if(s.startsWith('./'))return n(s+'.ts',c);throw e;}}});
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {exemptionList, extractAndrewIds, extractAndrewIdsDetailed}=await import('./exemptions.ts');
test('whitespace list, deduplication and successive courses preserve entries',()=>{
 const a=exemptionList('95703',' ab1\tab2\nab1  ab3 ',[]);
 assert.equal(a.count,3);assert.equal(a.added,3);
 const b=exemptionList('Stats','ab1 ab4',[{course:'95-796',title:'Stats'}],a.csv);
 assert.equal(b.csv.split('\n').filter(Boolean).length,6);
 assert.ok(b.csv.includes('ab3,95-703'));assert.ok(b.csv.includes('ab1,95-796'));
 assert.equal(exemptionList('95-703','ab1',[],b.csv).added,0);
});
test('name dash id and comma-separated pastes',()=>{
 assert.deepEqual(extractAndrewIds('Alex Kim - akim2\nBailey Chen – bchen3'), ['akim2','bchen3']);
 assert.deepEqual(extractAndrewIds('akim2, bchen3, akim2'), ['akim2','bchen3']);
 const r=exemptionList('95-703','First Last - ab1\nOther Person - ab2',[]);
 assert.equal(r.count,2);assert.equal(r.added,2);
});
test('invalid and ambiguous entries fail without replacing previous data',()=>{
 for(const ids of ['', 'abc@example.edu']) assert.throws(()=>exemptionList('95-703',ids,[]));
 assert.throws(()=>exemptionList('Stats','ab1',[{course:'95-796',title:'Stats'},{course:'90-707',title:'Stats'}]));
 assert.throws(()=>exemptionList('95-703','ab1',[],'bad,headers\nab1,95-703\n'));
});
// case 8 (the owner's QA list, 2026-11-05): paste edges in the exemption box
test('case 8: commas, spaces, new lines, tabs, semicolons and a mix all give the same IDs', () => {
 for (const v of ['ab1,ab2, ab3', 'ab1 ab2   ab3', 'ab1\nab2\r\nab3', 'ab1, ab2\nab3', 'ab1;ab2\tab3', 'ab1\nab2\nab3\n'])
  assert.deepEqual(extractAndrewIds(v), ['ab1','ab2','ab3'], JSON.stringify(v));
});
test('case 8: full names are never read as Andrew IDs, and the page is told which words were skipped', () => {
 assert.deepEqual(extractAndrewIdsDetailed('Ada Lovelace\nAlan Turing'), {ids: [], names: ['Ada','Lovelace','Alan','Turing']});
 assert.throws(() => exemptionList('95-703', 'Ada Lovelace\nLovelace, Ada', []), /look like names, not Andrew IDs: Ada, Lovelace/);
 assert.deepEqual(extractAndrewIds('Ada Lovelace - al12\nTuring, Alan – at34\nMary-Jane Smith - ms12'), ['al12','at34','ms12']);
 const r = exemptionList('95-703', 'ab1\nGrace Hopper', []);
 assert.equal(r.added, 1); assert.deepEqual(r.names, ['Grace','Hopper']);
});
test('case 8: upper-case IDs are kept, lower-cased', () => {
 assert.deepEqual(extractAndrewIds('AB1 Ab2'), ['ab1','ab2']);
});
test('case 8: several course codes in one box exempt every pasted ID from each course', () => {
 for (const box of ['95-703 95-796', '95703,95796', '95-703; 95-796']) {
  const r = exemptionList(box, 'ab1 ab2', []);
  assert.deepEqual(r.courses, ['95-703','95-796']); assert.equal(r.added, 4);
 }
 assert.throws(() => exemptionList('95-703 Stats', 'ab1', []), /one or more course numbers/);
});
test('case 8: switching to another course mid-flow keeps the earlier rows', () => {
 const a = exemptionList('90-707', 'ab1 ab2', []);
 const b = exemptionList('90-710', 'ab2 ab3', [], a.csv);
 assert.deepEqual(b.entries, [['ab1','90-707'],['ab2','90-707'],['ab2','90-710'],['ab3','90-710']]);
});
test('case 8 (PR #131 review): several "Name - id" entries on one line keep every ID', () => {
 assert.deepEqual(extractAndrewIds('Ada Lovelace - al12, Grace Hopper - gh12; Alan Turing - at34'), ['al12','gh12','at34']);
 assert.deepEqual(extractAndrewIdsDetailed('Lovelace, Ada - al12, ab9'), {ids: ['al12','ab9'], names: ['Lovelace','Ada']});
});
test('case 8 (PR #131 review): the surname half of "Last, First - id" is a name whatever its case, never an ID', () => {
 assert.deepEqual(extractAndrewIdsDetailed('DE LA CRUZ, Maria - mc12'), {ids: ['mc12'], names: ['DE','LA','CRUZ','Maria']});
 assert.deepEqual(extractAndrewIdsDetailed('van Dyke, Dick - vd1, ab9'), {ids: ['vd1','ab9'], names: ['van','Dyke','Dick']});
 assert.deepEqual(extractAndrewIds('Lovelace, Ada - al12; Hopper, Grace - gh12'), ['al12','gh12']);
});
test('case 8 (PR #131 review): a bare ID before a "Name - id" entry is kept when a hard separator or a digit marks it', () => {
 assert.deepEqual(extractAndrewIdsDetailed('ab1; Grace Hopper - gh12'), {ids: ['ab1','gh12'], names: ['Grace','Hopper']});
 assert.deepEqual(extractAndrewIdsDetailed('ab1, Grace Hopper - gh12'), {ids: ['ab1','gh12'], names: ['Grace','Hopper']});
 assert.deepEqual(extractAndrewIdsDetailed('DE LA CRUZ, Maria - mc12 | ab9'), {ids: ['mc12','ab9'], names: ['DE','LA','CRUZ','Maria']});
});
