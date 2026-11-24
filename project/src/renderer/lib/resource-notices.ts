import { useResourceStore } from '../stores/resource-store';
import { useNotificationStore } from '../stores/notification-store';

let diskLevel = 'normal';
let pressure = 'green';
let lastPressureNotice = 0;
function retire(type: string): void {
  const store = useNotificationStore.getState();
  for (const item of store.history) if (item.type === type && !item.sessionId) { store.dismiss(item.id); store.markRead(item.id); }
}
useResourceStore.subscribe(({ snapshot }, previous) => {
  if (!snapshot || snapshot === previous.snapshot) return;
  const storage = snapshot.storage;
  if (storage && storage.level !== diskLevel && storage.level !== 'unknown') {
    diskLevel = storage.level; retire('storage-error');
    if (storage.level !== 'normal') useNotificationStore.getState().notify({
      type: 'storage-error', source: 'Storage', priority: storage.level === 'critical' ? 'critical' : 'high', persistent: true,
      title: 'App data drive is running low on space',
      body: `${(storage.availableBytes / 1073741824).toFixed(1)} GB remains. Keep space available for terminal transcripts and saved history. SpaleStudio does not delete your data.`,
    });
  }
  const level = snapshot.managed === true ? snapshot.pressure : 'green';
  if (level !== pressure) {
    pressure = level;
    if (pressure === 'green' || pressure === 'yellow') retire('resource-pressure');
    else if (Date.now() - lastPressureNotice > 60_000) {
      lastPressureNotice = Date.now();
      useNotificationStore.getState().notify({ type: 'resource-pressure', source: 'Resources', priority: 'normal',
        title: 'New work is waiting for system resources',
        body: 'SpaleStudio is reducing background work. Running agents and unsaved files remain open.', ttlMs: 8000 });
    }
  }
});
