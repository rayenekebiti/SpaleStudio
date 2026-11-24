import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {technicalDetails} from '../src/renderer/lib/diagnostic-details';
import {DIAGNOSTIC_SCHEMA,sanitizeDiagnosticDetails} from '../src/shared/diagnostic-details';
const error={name:'TypeError',message:'Cannot read properties of undefined: private-secret C:/Users/private/file token=private-secret',stack:'TypeError: private-secret\n at render (http://localhost/src/renderer/components/terminal/TerminalPanel.tsx:140:7)\n at private-secret (C:/Users/private/secret.js:4:1)'};
const details=technicalDetails(error,'history','replay-history',{archiveCount:2});
assert.equal(details.errorCode,'null-reference');assert.equal(details.errorType,'TypeError');assert.deepEqual(details.stack,[{module:'TerminalPanel',line:140,column:7,file:'TerminalPanel.tsx'}]);assert.equal(details.facts.archiveCount,2);
assert(!JSON.stringify(details).includes('private-secret'));assert(!JSON.stringify(details).includes('localhost'));assert(!JSON.stringify(details).includes('Users'));
const raw={...details,account:'private-secret',message:'private-secret',facts:{archiveCount:2,osError:'private-secret'},stack:[{module:'App',line:3,path:'private-secret'},{module:'private-secret',line:8}]};
const safe=sanitizeDiagnosticDetails(raw);assert.deepEqual(safe.stack,[{module:'App',line:3}]);assert.deepEqual(safe.facts,{archiveCount:2});assert(!JSON.stringify(safe).includes('private-secret'));
assert.equal(technicalDetails('The previous terminal session is still running','history','replay-history').errorCode,'archive-writer-active');
console.log('Technical crash diagnostics: safe classification, application stack, numeric context, and private-data exclusion passed.');

assert.equal(technicalDetails(new ReferenceError('privateName is not defined')).errorCode,'reference-missing');
assert.equal(technicalDetails(new ReferenceError("Cannot access 'privateName' before initialization")).errorCode,'initialization-order');
assert.deepEqual(technicalDetails({stack:'at render (https://tauri.localhost/assets/SwarmPanel-Abcdef12.js:8:2)'}).stack,[{module:'SwarmPanel',line:8,column:2,file:'SwarmPanel-Abcdef12.js'}]);
assert.deepEqual(technicalDetails({stack:'at render (C:/private/privateName-Abcdef12.js:8:2)'}).stack,[]);

assert.deepEqual(technicalDetails({stack:'at work (https://tauri.localhost/assets/draft-timing-Abcdef12.js:8:2)'}).stack,[{module:'draft-timing',line:8,column:2,file:'draft-timing-Abcdef12.js'}]);
assert.deepEqual(sanitizeDiagnosticDetails({stack:[{module:'App',line:1,file:'C:/private/App.js'}]}).stack,[{module:'App',line:1}]);

assert.deepEqual(technicalDetails({name:'RangeError',stack:'at observe (http://localhost/src/renderer/lib/cross-window-observers.ts:97:23)'}).stack,
 [{module:'cross-window-observers',file:'cross-window-observers.ts',line:97,column:23}]);
const nativeSchema=JSON.parse(readFileSync(new URL('../src-tauri/src/diagnostic-schema.json',import.meta.url),'utf8'));
assert.deepEqual(nativeSchema,DIAGNOSTIC_SCHEMA);
assert.deepEqual(Object.keys(DIAGNOSTIC_SCHEMA),Object.keys(nativeSchema));
for(const key of Object.keys(nativeSchema)){const d=Object.getOwnPropertyDescriptor(DIAGNOSTIC_SCHEMA,key)!;assert.equal(typeof d.get,'function',key);assert.equal(d.enumerable,true,key);}
assert.equal(JSON.stringify(DIAGNOSTIC_SCHEMA),JSON.stringify(nativeSchema));
assert.equal(DIAGNOSTIC_SCHEMA.modules,DIAGNOSTIC_SCHEMA.modules,'built once, not per read');
