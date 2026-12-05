import { invalidateRightPanelCloseApproval, registerRightPanelCloseGuard } from '../right-panel-owners';

interface MemoryClosePorts { dirty: () => boolean; flush: () => Promise<boolean> }
interface Registration { mounted: boolean; ports: MemoryClosePorts; scopes: string[]; rebind: (ownerRowKey:string|undefined)=>void; release: () => void }
const registrations = new Map<string, Registration>();

export function registerMemoryCloseGuards(key: string, tabId: string, ownerRowKey: string | undefined, ports: MemoryClosePorts): () => void {
  registrations.get(key)?.release();
  const off: Array<() => void> = [];
  const registration: Registration = { mounted: true, ports, scopes:[], rebind: owner => {
    const scopes=[`tool:${tabId}`,...(owner?[`row:${owner}`]:[])];
    if(JSON.stringify(scopes)===JSON.stringify(registration.scopes))return;
    for(const dispose of off.splice(0))dispose();
    registration.scopes=scopes;
    for(const scope of scopes)off.push(registerRightPanelCloseGuard(scope,confirm,ports.dirty));
  }, release: () => {
    for (const dispose of off.splice(0)) dispose();
    if (registrations.get(key) === registration) registrations.delete(key);
  } };
  registrations.set(key, registration);
  const confirm = async () => {
    if (registrations.get(key) !== registration) return false;
    if (!ports.dirty()) return true;
    const ok = await ports.flush();
    if (registrations.get(key) !== registration) return ok && !ports.dirty() && !registrations.has(key);
    if (ok && !ports.dirty() && !registration.mounted) registration.release();
    return ok && !ports.dirty();
  };
  registration.rebind(ownerRowKey);
  return () => {
    registration.mounted = false;
    if (!ports.dirty()) registration.release();
  };
}

export function invalidateMemoryCloseGuards(key: string): void {
  for (const scope of registrations.get(key)?.scopes ?? []) invalidateRightPanelCloseApproval(scope);
}

export function settleMemoryCloseGuards(key: string): void {
  const registration = registrations.get(key);
  if (registration && !registration.mounted && !registration.ports.dirty()) registration.release();
}

export function rebindMemoryCloseGuards(key:string,ownerRowKey:string):void {
  registrations.get(key)?.rebind(ownerRowKey);
}
