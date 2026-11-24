import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {object} from '../src/shared/sanitize-helpers';
const plain={a:1};assert.equal(object(plain),plain);
const nested={deep:{x:'y'}};assert.equal(object(nested),nested);assert.equal(object(nested).deep,nested.deep);
const empty={};assert.equal(object(empty),empty);
for(const v of [null,undefined,[],['a'],'text',42,0,-1,NaN,true,false]){assert.deepEqual(object(v),{});assert.notEqual(object(v),v);}
assert.deepEqual(Object.keys(object(null)),[]);
for(const file of ['../src/shared/lifecycle-journal.ts','../src/shared/diagnostic-details.ts']){
  const source=readFileSync(new URL(file,import.meta.url),'utf8');
  assert(!/(const|let|var)\s+object\s*=|function\s+object\s*\(/.test(source),`${file} must not define a local object()`);
}
console.log('sanitize-helpers object(): identity for plain objects, empty object for non-objects, no local object definitions in lifecycle-journal/diagnostic-details.');