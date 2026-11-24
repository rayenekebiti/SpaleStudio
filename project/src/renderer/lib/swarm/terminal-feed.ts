type DataListener = (id: string, data: string) => void;
type ExitListener = (id: string, code: number) => void;

const dataListeners = new Set<DataListener>();
const exitListeners = new Set<ExitListener>();
let attached = false;

function attach(): void {
  if (attached) return;
  attached = true;
  try {
    window.spalestudio.onTerminalData((id, data) => {
      for (const l of dataListeners) {
        try { l(id, data); } catch (e) { console.warn('[swarm] data listener threw', e); }
      }
    });
    window.spalestudio.onTerminalExit((id, code) => {
      for (const l of exitListeners) {
        try { l(id, code); } catch (e) { console.warn('[swarm] exit listener threw', e); }
      }
    });
  } catch (e) {
    console.warn('[swarm] terminal feed unavailable', e);
  }
}

export function onTerminalData(listener: DataListener): () => void {
  attach();
  dataListeners.add(listener);
  return () => { dataListeners.delete(listener); };
}

export function onTerminalExit(listener: ExitListener): () => void {
  attach();
  exitListeners.add(listener);
  return () => { exitListeners.delete(listener); };
}

export function onSessionData(sessionId: string, listener: (data: string) => void): () => void {
  return onTerminalData((id, data) => { if (id === sessionId) listener(data); });
}


type InputListener = (id: string, data: string) => void;
const inputListeners = new Set<InputListener>();

export function onTerminalInput(listener: InputListener): () => void {
  inputListeners.add(listener);
  return () => { inputListeners.delete(listener); };
}

export function emitTerminalInput(id: string, data: string): void {
  for (const l of inputListeners) {
    try { l(id, data); } catch (e) { console.warn('[swarm] input listener threw', e); }
  }
}
