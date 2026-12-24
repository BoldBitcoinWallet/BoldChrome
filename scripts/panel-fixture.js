// Loaded only by Playwright, never packaged with the wallet.
(() => {
  const data = {};
  const local = {
    get(_keys, cb) {
      cb({ ...data });
    },
    set(values, cb) {
      Object.assign(data, values);
      cb?.();
    },
    remove(keys, cb) {
      for (const key of [keys].flat()) delete data[key];
      cb?.();
    },
  };
  Object.assign(window.chrome, {
    storage: { local, onChanged: { addListener() {}, removeListener() {} } },
    runtime: { getURL: (path) => new URL(path, location.origin).href },
    tabs: {
      create: ({ url }) => {
        data.openedTab = url;
      },
      // Side-panel fixture: no current tab. Tests may set fixture.currentTab.
      getCurrent: (cb) => cb(data.currentTab),
    },
    permissions: {
      contains(_options, done) {
        done(false);
      },
      request(_options, done) {
        done(!!data.allowHost);
      },
    },
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      async getUserMedia() {
        throw new DOMException('Fixture camera denied', 'NotAllowedError');
      },
    },
  });
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText(text) {
        data.copied = text;
      },
    },
  });
  Object.assign(window, { fixture: data });
})();
