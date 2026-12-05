const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),assert=require('node:assert/strict');
const source=fs.readFileSync('src/renderer/components/right-panel/skills-data.ts','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const sandbox={exports:{}};vm.runInNewContext(compiled,sandbox,{timeout:1000});
const rows=JSON.parse(JSON.stringify(sandbox.exports.BUILTIN_SKILLS)).map(({id,title,content})=>({id,title,content}));
assert(rows.length>0&&rows.length<=32);assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
const path='src/shared/automation-builtin-skills.json',expected=JSON.stringify(rows,null,2)+'\n';
if(process.argv.includes('--write'))fs.writeFileSync(path,expected);else assert.equal(fs.readFileSync(path,'utf8'),expected,'Native paste built-ins must match the actual Skills cards; run this script --write.');
console.log(`${rows.length} exact built-in skill bodies ${process.argv.includes('--write')?'written':'verified'}.`);
