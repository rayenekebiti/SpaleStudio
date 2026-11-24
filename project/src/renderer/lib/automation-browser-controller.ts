type Controller = { current: () => boolean; recover: () => void };
type Entry = Controller & { generation: string };
const controllers = new Map<string, Entry>();

export function registerAutomationBrowser(scope: string, controller: Controller): () => void {
  const entry = { ...controller, generation: crypto.randomUUID() };
  controllers.set(scope, entry);
  return () => { if (controllers.get(scope) === entry) controllers.delete(scope); };
}
export function automationBrowserController(scope: string): string | null {
  const entry = controllers.get(scope);
  return entry?.current() ? entry.generation : null;
}
export function recoverAutomationBrowser(scope: string, expectedGeneration: string): void {
  const entry = controllers.get(scope);
  if (!entry || !entry.current() || entry.generation !== expectedGeneration) throw Error('The browser panel controller changed or is no longer active.');
  entry.recover();
}
