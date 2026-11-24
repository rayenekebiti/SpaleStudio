const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const file=path.join(process.env.USERPROFILE,'.claude.json');
const entry=JSON.parse(fs.readFileSync(file,'utf8')).mcpServers?.['spalecontest-memory'];
if (!entry || !entry.args?.includes('--mcp-memory') || entry.env) throw Error('No credential-free supported SpaleMemory registration. Inspect it before probing.');
const child=cp.spawn(entry.command,entry.args,{cwd:process.cwd(),windowsHide:true,stdio:['pipe','pipe','pipe']});
let buffer='';let finished=false;
const timer=setTimeout(()=>{child.kill();process.exitCode=1;console.error('Registered memory server did not answer within 20 seconds.');},20000);
child.stdout.setEncoding('utf8');child.stderr.resume();
child.stdout.on('data',chunk=>{
  buffer+=chunk;if(buffer.length>1024*1024){child.kill();throw Error('Oversized MCP response');}
  let newline;
  while((newline=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);
    let response;try{response=JSON.parse(line);}catch{continue;}
    if(response.id===1){
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})+'\n');
    }
    if(response.id===2){
      const tools=response.result?.tools?.map(t=>t.name);
      if(!tools?.includes('memory_search')) process.exitCode=1;
      console.log(JSON.stringify({registered:true,connected:!!tools?.includes('memory_search'),tools,error:response.error?.message}));
      finished=true;clearTimeout(timer);child.stdin.end();
    }
  }
});
child.on('error',error=>{clearTimeout(timer);process.exitCode=1;console.error(error.code||error.message);});
child.on('close',()=>{clearTimeout(timer);if(!finished)process.exitCode=1;});
child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'spalestudio-readonly-verifier',version:'1'}}})+'\n');
