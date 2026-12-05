type Owner={ready():boolean;retain(data:string):void;ended?():void;held?(active:boolean):void};
const owners=new Map<string,Set<Owner>>(),held=new Map<string,symbol>();
export function registerTerminalInsertOwner(id:string,owner:Owner):()=>void{
 const rows=owners.get(id)??new Set<Owner>();rows.add(owner);owners.set(id,rows);
 return()=>{rows.delete(owner);owner.ended?.();if(!rows.size)owners.delete(id);};
}
export function terminalInsertHeld(id:string):boolean{return held.has(id);}
export function requireTerminalInsertOwner(id:string):void{
 const rows=owners.get(id);if(rows?.size!==1||![...rows][0].ready())throw Error('One ready terminal panel with no local unsent draft is required for this paste.');
}
export function holdTerminalInsertOwner(id:string):()=>void{
 requireTerminalInsertOwner(id);if(held.has(id))throw Error('Another selected paste owns this terminal.');const lease=Symbol(id);held.set(id,lease);
 const owner=[...owners.get(id)!][0];
 owner.held?.(true);
 const timer=setTimeout(()=>{if(held.get(id)===lease){owner.ended?.();owner.held?.(false);held.delete(id);}},8000);
 return()=>{clearTimeout(timer);if(held.get(id)===lease){held.delete(id);owner.held?.(false);}};
}
export function retainHeldTerminalInput(id:string,data:string):boolean{
 if(!held.has(id))return false;
 const rows=owners.get(id);if(rows?.size===1)[...rows][0].retain(data);
 return true;
}
export function retainedInsertText(previous:string,data:string):string{
 if(data==='\x7f'||data==='\b')return previous.slice(0,-1);
 const cleaned=data.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
 if(new TextEncoder().encode(previous+cleaned).length>65536)throw Error('The held local draft is full. Finish the current paste before adding more text.');
 return previous+cleaned;
}
