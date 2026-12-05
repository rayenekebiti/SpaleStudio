const fs=require('node:fs'),assert=require('node:assert/strict');
const path='src/shared/automation-catalog.json',catalog=JSON.parse(fs.readFileSync(path,'utf8'));
for(const file of fs.readdirSync('src/shared').filter(n=>/^automation-additions-[a-z-]+\.json$/.test(n)).sort()){
  const adapter=file.slice('automation-additions-'.length,-'.json'.length),fragment=JSON.parse(fs.readFileSync('src/shared/'+file,'utf8'));
  for(const raw of Array.isArray(fragment)?fragment:fragment.operations){
    const op={...raw,adapter};const index=catalog.operations.findIndex(o=>o.name===op.name);
    if(process.argv.includes('--write')){if(index<0)catalog.operations.push(op);else catalog.operations[index]=op;if(!catalog.domains.includes(op.domain))catalog.domains.push(op.domain);}
    else assert.deepEqual(catalog.operations[index],op,`Synchronize ${op.name} from ${file}`);
  }
}
if(process.argv.includes('--write'))fs.writeFileSync(path,JSON.stringify(catalog,null,2)+'\n');
console.log('PASS automation feature fragments: '+catalog.operations.length+' operations');
