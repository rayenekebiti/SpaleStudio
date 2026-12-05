export interface DeviceRefreshOptions { afterCurrent?: boolean }

export function createCoalescedRefresh<T>(query: () => Promise<T>): (options?: DeviceRefreshOptions) => Promise<T> {
  let pending: Promise<T> | null = null;
  const refresh = (options?: DeviceRefreshOptions): Promise<T> => {
    if (options?.afterCurrent === true && pending) {
      return pending.then(() => refresh(), () => refresh());
    }
    if (!pending) {
      pending = Promise.resolve().then(query).finally(() => { pending = null; });
    }
    return pending;
  };
  return refresh;
}
