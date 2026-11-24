(() => {
  const invokeKey = __INVOKE_KEY__;
  Object.defineProperty(window.__TAURI_INTERNALS__, 'postMessage', {
    value: function ({ cmd, callback, error, payload, options }) {
      try {
        const data = JSON.stringify({
          cmd, callback, error, payload,
          options: { ...options, customProtocolIpcBlocked: true },
          __TAURI_INVOKE_KEY__: invokeKey,
        }, (_key, value) => {
          if (value instanceof Map) return Object.fromEntries(value.entries());
          if (value instanceof Uint8Array) return Array.from(value);
          if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
          if (value && typeof value === 'object' && '__TAURI_TO_IPC_KEY__' in value) {
            return value.__TAURI_TO_IPC_KEY__();
          }
          return value;
        });
        window.ipc.postMessage(data);
      } catch (reason) {
        window.__TAURI_INTERNALS__.runCallback(error, String(reason));
      }
    },
  });
})();
