const editing=new Map<string,Set<symbol>>();
export function registerSkillSourceEditor(slug:string):()=>void {
  const key=slug.toLowerCase(),id=Symbol(key),rows=editing.get(key)??new Set<symbol>();rows.add(id);editing.set(key,rows);
  return ()=>{rows.delete(id);if(!rows.size)editing.delete(key);};
}
export function requireSkillSourceClosed(slug:string):void {
  if(editing.get(slug.toLowerCase())?.size)throw Error('This skill source is open in its editor. Save and close that form before changing its stored source.');
}
export function requireNoFloatingSkills(ids:unknown,panels:Record<string,{component:string}>):void {
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw Error('Cannot verify detached Skills editors. Try again once window state is available.');
  for(const id of new Set([...ids,...Object.keys(panels)]))if(id==='dock_spale_skills'||!panels[id]||panels[id].component==='spale-skills')throw Error('Dock detached Skills windows before changing a private source. Their drafts belong to another renderer.');
}
export function updateSkillMetadata(source:string,metadata:{title?:string;description?:string;category?:string}):string {
  const match=source.match(/^((?:\uFEFF)?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/);
  if(!match)throw Error('This skill has no valid front matter. Repair it in the Skills editor first.');
  const newline=match[1].endsWith('\r\n')?'\r\n':'\n',lines=match[2].split(/\r?\n/);
  for(const [key,value] of Object.entries(metadata)){
    if(!['title','description','category'].includes(key)||typeof value!=='string')throw Error('Unsupported skill metadata field.');
    const indexes=lines.flatMap((line,index)=>new RegExp(`^${key}[ \\t]*:`,'i').test(line)?[index]:[]);
    if(indexes.length>1)throw Error('Duplicate skill metadata keys require repair in the Skills editor.');
    if(indexes.length&&(/:\s*[>|][-+]?\s*$/.test(lines[indexes[0]])||/^\s+\S/.test(lines[indexes[0]+1]??'')))throw Error('Multiline front matter requires repair in the Skills editor.');
    const replacement=`${key}: ${JSON.stringify(value)}`;
    if(indexes.length)lines[indexes[0]]=replacement;else lines.push(replacement);
  }
  return match[1]+lines.join(newline)+match[3]+source.slice(match[0].length);
}
