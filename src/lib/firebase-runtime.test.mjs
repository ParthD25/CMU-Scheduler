import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
test('Firebase Admin loads and verifies signatures when require(esm) is disabled',()=>{
 execFileSync(process.execPath,['--no-experimental-require-module','scripts/firebase-runtime-smoke.cjs'],{stdio:'pipe'});
});
