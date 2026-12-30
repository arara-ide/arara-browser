(() => {
  if (globalThis.AraraFocus) return;
  const IDLE_MS = 15000;
  const queues = new Map(), sessions = new Map();

  function enqueue(windowId, perform) {
    const previous = queues.get(windowId) ?? Promise.resolve();
    const result = previous.then(perform);
    const release = () => { if (queues.get(windowId) === tail) queues.delete(windowId); };
    const tail = result.then(release, release);
    queues.set(windowId, tail);
    return result;
  }

  function forget(windowId) {
    const state = sessions.get(windowId);
    if (state) for (const timer of state.clients.values()) clearTimeout(timer);
    sessions.delete(windowId);
  }

  async function restore(windowId, state) {
    try {
      if (state.interrupted || state.original === undefined || state.original === state.target) return;
      const [original, target] = await Promise.all([chrome.tabs.get(state.original), chrome.tabs.get(state.target)]);
      if (sessions.get(windowId) !== state || state.interrupted || original.windowId !== windowId || target.windowId !== windowId || !target.active) return;
      await chrome.tabs.update(original.id, { active: true });
    } catch {
    } finally {
      if (sessions.get(windowId) === state) forget(windowId);
    }
  }

  async function begin(windowId, client) {
    const [active] = await chrome.tabs.query({ windowId, active: true });
    let state = sessions.get(windowId);
    if (!state) {
      state = { original: active?.id, target: active?.id, clients: new Map(), interrupted: false };
      sessions.set(windowId, state);
    } else if (active?.id !== state.target) state.interrupted = true;
    clearTimeout(state.clients.get(client));
    state.clients.set(client, undefined);
    return state;
  }

  function release(windowId, state, client) {
    clearTimeout(state.clients.get(client));
    if (state.clients.delete(client) && !state.clients.size) return restore(windowId, state);
  }

  function renew(windowId, state, client) {
    clearTimeout(state.clients.get(client));
    const timer = setTimeout(() => void enqueue(windowId, () => {
      if (sessions.get(windowId) === state && state.clients.get(client) === timer) return release(windowId, state, client);
    }), IDLE_MS);
    state.clients.set(client, timer);
  }

  function keepAlive(client) {
    let active = false;
    for (const [windowId, state] of sessions) {
      if (state.clients.get(client) === undefined) continue;
      renew(windowId, state, client);
      active = true;
    }
    return active;
  }

  function place({ id, windowId }, leavesWindow, perform) {
    return enqueue(windowId, async () => {
      const state = sessions.get(windowId);
      if (leavesWindow && state?.target === id && !state.interrupted) await restore(windowId, state);
      return perform();
    });
  }

  function run({ id, windowId }, { client, separateWindow }, perform) {
    return enqueue(windowId, async () => {
      const tab = await chrome.tabs.get(id);
      if (tab.windowId !== windowId) throw new Error('The tab moved to another window.');
      const state = separateWindow ? undefined : await begin(windowId, client);
      try {
        if (!tab.active && !state?.interrupted) {
          const previous = state?.target;
          if (state) state.target = id;
          try {
            await chrome.tabs.update(id, { active: true });
          } catch (error) {
            if (state) state.target = previous;
            throw error;
          }
        }
        return await perform(tab);
      } finally {
        if (state && sessions.get(windowId) === state) renew(windowId, state, client);
      }
    });
  }

  function finish(client) {
    const windows = new Set([...sessions.keys(), ...queues.keys()]);
    return Promise.all([...windows].map(windowId => enqueue(windowId, () => {
      const state = sessions.get(windowId);
      if (!state) return;
      return client === undefined ? restore(windowId, state) : release(windowId, state, client);
    })));
  }

  chrome.tabs.onActivated.addListener(({ windowId, tabId }) => {
    const state = sessions.get(windowId);
    if (state && state.target !== tabId) state.interrupted = true;
  });
  chrome.windows.onRemoved?.addListener(forget);
  globalThis.AraraFocus = { run, finish, keepAlive, place, IDLE_MS };
})();
