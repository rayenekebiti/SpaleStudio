if (typeof globalThis.window === 'undefined') {
  const bridge = new Proxy({}, {
    get: (target, key) => {
      if (key in target) return target[key];
      if (typeof key === 'string' && /^on[A-Z]/.test(key)) return () => () => {};
      return async () => undefined;
    },
  });
  const events = new EventTarget();
  globalThis.window = Object.assign(globalThis, {
    __resourcePreview: true,
    spalestudio: bridge,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  });
}
