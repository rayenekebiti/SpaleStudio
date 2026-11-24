import type { Skill } from '../right-panel/skills-data';
import type { InstalledSkillRecord } from './skills-library';
export type CopyStatus = 'current' | 'differs' | 'unknown';
export interface SkillRevision { sha256: string; bodySha256: string; content: string }
export const hashText = async (text: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))).map(b => b.toString(16).padStart(2,'0')).join('');
export function skillText(s: Pick<Skill,'id'|'description'|'content'>): string {
 const body=s.content.replace(/\r\n/g,'\n');
 return `---\nname: ${s.id}\ndescription: ${JSON.stringify(s.description.replace(/\s+/g,' ').trim())}\n---\n\n${body}${body.endsWith('\n')?'':'\n'}`;
}
export async function skillRevisions(skills: Skill[]): Promise<Record<string,SkillRevision>> {
 const out:Record<string,SkillRevision>={};
 await Promise.all(skills.map(async s=>{const content=skillText(s);out[s.id]={content,sha256:await hashText(content),bodySha256:await hashText(s.content.replace(/\r\n/g,'\n').trim())};}));
 return out;
}
export function copyStatus(copy: Pick<InstalledSkillRecord,'sha256'|'bodySha256'|'program'>, expected?:SkillRevision):CopyStatus {
 if(!copy.sha256||!expected)return 'unknown';
 if(copy.sha256===expected.sha256)return 'current';
 if(copy.program==='spalestudio'&&copy.bodySha256===expected.bodySha256)return 'current';
 return 'differs';
}
export function copyLabel(status:CopyStatus):string {
 if(status==='unknown')return 'Installed - version unknown';
 return status==='current'?'Matches bundled instruction':'Different from bundled instruction - review update';
}
export function replaceBody(original:string,replacement:string):string {
 const old=original.replace(/\r\n/g,'\n'),next=replacement.replace(/\r\n/g,'\n');
 const nextEnd=next.startsWith('---\n')?next.indexOf('\n---\n'):-1;
 const body=nextEnd>=0?next.slice(nextEnd+5).trimStart():next;
 const end=old.startsWith('---\n')?old.indexOf('\n---\n'):-1;
 return end>=0?old.slice(0,end+5)+'\n'+body:body;
}
