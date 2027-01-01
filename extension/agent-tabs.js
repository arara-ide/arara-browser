(() => {
  if (globalThis.AraraTabs) return;
  const focus = globalThis.AraraFocus;
  const DEFAULT_CLIENT = 'default';
  const controlled = new Map(), preparing = new Map();
  const session = () => chrome.storage.session;
  const selectionKey = client => `arara.selection.${clientOf(client)}`;
  const ownershipKey = id => `arara.window.${id}`;
  const workWindowPrefix = 'arara.workWindow.';
  const workWindowKey = id => `${workWindowPrefix}${id}`;
  const workWindowId = record => record?.windowId ?? record;
  const stored = async key => (await session().get(key))[key];
  const selectedFor = client => stored(selectionKey(client));
  const select = (client, id) => session().set({ [selectionKey(client)]: id });
  const clientOf = client => typeof client === 'string' && client ? client : DEFAULT_CLIENT;
  const DEVICES = { desktop: { width: 1366, height: 768 }, mobile: { width: 375, height: 667 } };
  const pageAllowed = url => /^(?:https?|file):/.test(url ?? '');
  const httpUrl = value => {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
    } catch { return null; }
  };
  const mapCookie = cookie => {
    const mapped = {
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path,
      secure: Boolean(cookie.secure),
      httpOnly: Boolean(cookie.httpOnly),
      sameSite: cookie.sameSite,
      hostOnly: Boolean(cookie.hostOnly),
      session: Boolean(cookie.session),
    };
    if (typeof cookie.expirationDate === 'number') mapped.expirationDate = cookie.expirationDate;
    return mapped;
  };
  const mergeCookies = lists => {
    const seen = new Set();
    const cookies = [];
    for (const list of lists) {
      for (const cookie of list) {
        const key = JSON.stringify([cookie.name, cookie.domain, cookie.path]);
        if (seen.has(key)) continue;
        seen.add(key);
        cookies.push(mapCookie(cookie));
      }
    }
    return cookies;
  };
  const zoomOf = tabId => Promise.resolve().then(() => chrome.tabs.getZoom?.(tabId)).then(zoom => (Number(zoom) > 0 ? Number(zoom) : 1)).catch(() => 1);
  let logo;
  const cursorLogo = () => logo ??= fetch(chrome.runtime.getURL('arara.svg')).then(response => response.text()).catch(() => '');
  async function stateFor(tabId) {
    const zoom = await zoomOf(tabId);
    const mark = controlled.has(tabId) ? await cursorLogo() : '';
    return { active: controlled.has(tabId), zoom, logo: mark, revealId: controlled.get(tabId) };
  }
  const sendCursor = tabId => stateFor(tabId).then(state => chrome.tabs.sendMessage(tabId, { type: 'agentCursorState', state })).catch(() => {});
  async function setCursor({ tabId, active, revealId }) {
    if (!active) {
      const ids = [...controlled.keys()];
      controlled.clear();
      restoring = arranging.then(() => focus.finish()).then(() => restoreTabs()).catch(() => {});
      arranging = restoring;
      await Promise.all([...ids.map(sendCursor), arranging]);
      return;
    }
    controlled.set(tabId, revealId);
    await sendCursor(tabId);
  }
  async function current(client) {
    const chosen = await selectedFor(client);
    const tab = chosen === undefined ? null : await chrome.tabs.get(chosen).catch(() => null);
    if (tab) return tab;
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!active) throw new Error('No open tab.');
    await select(client, active.id);
    return active;
  }
  let arranging = Promise.resolve(), restoring = arranging;
  async function restoreTabs(key = null) {
    const entries = Object.entries(await session().get(key))
      .filter(([key, record]) => key.startsWith(workWindowPrefix) && record?.origin)
      .sort(([, a], [, b]) => b.order - a.order);
    for (const [key, { windowId, origin }] of entries) {
      const id = Number(key.slice(workWindowPrefix.length));
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (tab?.windowId === windowId) {
        const peers = await chrome.tabs.query({ windowId: origin.windowId }).catch(() => []);
        const active = peers.find(peer => peer.active);
        if (peers.length) {
          try {
            const moved = await chrome.tabs.move(id, { windowId: origin.windowId, index: Math.min(origin.index, peers.length) });
            if (active && moved?.active) await chrome.tabs.update(active.id, { active: true });
          } catch {
            continue;
          }
        }
      }
      await session().remove(key);
    }
  }
  async function arrangeWindow(tabId) {
    const tab = await chrome.tabs.get(tabId);
    const privateWindow = tab.incognito === true;
    const sharedKey = privateWindow ? 'arara.shared.private' : 'arara.shared.normal';
    const shared = globalThis.browser?.runtime?.getBrowserInfo ? await stored(sharedKey) : undefined;
    const members = shared === undefined ? [] : await chrome.tabs.query({ windowId: shared }).catch(() => []);
    const records = await Promise.all(members.map(member => stored(workWindowKey(member.id))));
    const reusable = members.some((member, i) => workWindowId(records[i]) === shared && Boolean(member.incognito) === privateWindow);
    if (reusable && shared === tab.windowId) return tab;
    const peers = await chrome.tabs.query({ windowId: tab.windowId });
    if (!peers.some(peer => peer.id !== tab.id)) return tab;
    if (reusable) {
      await chrome.tabs.move(tab.id, { windowId: shared, index: -1 });
    } else {
      await chrome.windows.create({ tabId: tab.id, focused: false, incognito: privateWindow }).catch(() => {});
    }
    const work = await chrome.tabs.get(tab.id);
    if (work.windowId === tab.windowId) return work;
    await session().set({ [workWindowKey(tab.id)]: {
      windowId: work.windowId,
      origin: { windowId: tab.windowId, index: tab.index },
      order: performance.timeOrigin + performance.now(),
    }, [sharedKey]: work.windowId });
    return work;
  }
  async function placeTab(tab, separateWindow) {
    const moving = arranging.then(async () => {
      if (separateWindow) return arrangeWindow(tab.id);
      await restoreTabs(workWindowKey(tab.id));
      return chrome.tabs.get(tab.id);
    });
    arranging = moving.catch(() => {});
    const work = await moving;
    if (work.windowId === tab.windowId || !pageAllowed(tab.url)) return work;
    await settled(tab.id, true);
    return chrome.tabs.get(tab.id);
  }
  async function prepareTab(tab, separateWindow) {
    const record = await stored(workWindowKey(tab.id));
    const inWorkWindow = workWindowId(record) === tab.windowId;
    let pending = preparing.get(tab.id);
    if (!pending && separateWindow !== inWorkWindow) {
      pending = focus.place(tab, separateWindow, () => placeTab(tab, separateWindow)).finally(() => preparing.delete(tab.id));
      preparing.set(tab.id, pending);
    }
    return pending ?? tab;
  }
  async function workTab(options, perform, { requiresPage = true, passive = false, targetId } = {}) {
    const { client, separateWindow, revealId } = options;
    await restoring;
    const tab = targetId === undefined ? await current(client) : await webTab(targetId);
    const url = tab.pendingUrl ?? tab.url;
    if (requiresPage && !pageAllowed(url)) throw new Error(`This tab (${url}) does not allow extensions. Navigate to a web page first.`);
    const work = passive && targetId !== undefined ? tab : await prepareTab(tab, separateWindow);
    if (requiresPage && !pageAllowed(work.url)) throw new Error(`This tab (${work.url}) does not allow extensions. Navigate to a web page first.`);
    const run = async target => {
      if (targetId !== undefined) {
        target = await webTab(targetId);
        if (!target.active || target.windowId !== work.windowId) throw new Error('Tab is no longer active.');
      }
      await setCursor({ active: true, tabId: target.id, revealId });
      return perform(target);
    };
    if (passive && targetId !== undefined) return focus.place(work, false, () => run(work));
    return passive ? run(work) : focus.run(work, options, run);
  }
  function settled(tabId, expectsPage = false) {
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve(); };
      const ready = tab => tab.status === 'complete' && (!expectsPage || pageAllowed(tab.url));
      const listener = (id, _info, tab) => { if (id === tabId && ready(tab)) done(); };
      const timer = setTimeout(done, 30000);
      chrome.tabs.onUpdated.addListener(listener);
      chrome.tabs.get(tabId).then(tab => { if (ready(tab)) done(); }).catch(done);
    });
  }
  const line = (tab, selected) => `${tab.id === selected ? '*' : ' '} pageId=${tab.id} ${tab.title ?? ''} — ${tab.url ?? ''}`;
  const webUrl = value => {
    const url = httpUrl(value);
    return url && !url.username && !url.password && url.href.length <= 4096;
  };
  const visibleWebTab = tab => !tab.incognito && webUrl(tab.url);
  const describeTab = tab => ({ id: tab.id, title: (tab.title ?? '').slice(0, 180), url: tab.url });
  async function webTab(id) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid tab.');
    const tab = await chrome.tabs.get(id);
    if (!visibleWebTab(tab) || tab.pendingUrl) throw new Error('Tab is unavailable.');
    return tab;
  }
  async function listPages(client, format) {
    if (format === 'tabs') {
      const tabs = (await chrome.tabs.query({})).filter(visibleWebTab);
      const owned = await session().get(null);
      const result = [];
      let size = 0;
      for (const tab of tabs) {
        const item = { ...describeTab(tab), active: tab.active, closable: owned[ownershipKey(tab.id)] !== undefined };
        size += JSON.stringify(item).length + 1;
        if (size > 190000) break;
        result.push(item);
      }
      return JSON.stringify(result);
    }
    const selected = await selectedFor(client);
    return (await chrome.tabs.query({})).map(tab => line(tab, selected)).join('\n');
  }
  async function navigate(args, options, targetId) {
    const history = ['back', 'forward', 'reload'].includes(args.type);
    const url = String(args.url ?? '');
    if (!history && !httpUrl(url)) throw new Error('navigate_page needs an http(s) url.');
    return workTab(options, async tab => {
      if (targetId !== undefined) await runInTab(tab.id, 'viewport', { op: 'verify', frame: args.frame });
      const traverse = targetId !== undefined && ['back', 'forward'].includes(args.type);
      const after = await followNavigation(tab.id, () => {
        if (traverse) return chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [args.type], func: direction => { history[direction](); } });
        if (args.type === 'back') return chrome.tabs.goBack(tab.id);
        if (args.type === 'forward') return chrome.tabs.goForward(tab.id);
        if (args.type === 'reload') return chrome.tabs.reload(tab.id);
        return chrome.tabs.update(tab.id, { url });
      }, { traverse });
      return `url: ${after.url}\ntitle: ${after.title}`;
    }, { requiresPage: history, targetId, passive: targetId !== undefined });
  }
  const HISTORY_START_MS = 1500;
  async function followNavigation(tabId, perform, { click = false, traverse = false } = {}) {
    const before = await chrome.tabs.get(tabId);
    let loading = false, moved = false, finished, timer, idle;
    const complete = new Promise(resolve => { finished = resolve; });
    const listener = (id, change, current) => {
      if (id !== tabId) return;
      if (change.status === 'loading') loading = true;
      if (loading || change.url) moved = true;
      if (current.status !== 'complete' || !pageAllowed(current.url) || current.pendingUrl) return;
      if (change.status === 'complete' && (loading || current.url !== before.url)) finished(current);
      if (change.url && !loading && current.url !== before.url && (click || traverse || current.url.split('#')[0] === before.url.split('#')[0])) finished(current);
    };
    chrome.tabs.onUpdated.addListener(listener);
    try {
      const result = await perform();
      if (click && !loading && !result?.navigation) return result;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Navigation timed out. Check the tab before continuing.')), 30000);
        if (traverse) idle = setTimeout(() => { if (!moved) reject(new Error('There is no page in this direction.')); }, HISTORY_START_MS);
      });
      const after = await Promise.race([complete, timeout]);
      return click ? `click done.\nurl: ${after.url}\ntitle: ${after.title}` : after;
    } finally {
      clearTimeout(timer);
      clearTimeout(idle);
      chrome.tabs.onUpdated.removeListener(listener);
    }
  }
  async function createPage(args, options, remember) {
    const { client, separateWindow } = options;
    const url = httpUrl(args.url) ? args.url : 'about:blank';
    const tab = await chrome.tabs.create({ url, active: false });
    await session().set({ [ownershipKey(tab.id)]: null, ...(remember ? { [selectionKey(client)]: tab.id } : {}) });
    if (args.background === false) await focus.run(await prepareTab(tab, separateWindow), options, () => {});
    await settled(tab.id, pageAllowed(url));
    return tab.id;
  }
  async function newPage(args, options) {
    await createPage(args, options, true);
    return listPages(options.client);
  }
  async function selectPage(args, client) {
    const tab = await chrome.tabs.get(Number(args.pageId ?? args.pageIdx));
    await select(client, tab.id);
    return listPages(client);
  }
  async function closePage(args, client, list = true) {
    const id = Number(args.pageId ?? await selectedFor(client));
    if (await stored(ownershipKey(id)) === undefined) throw new Error('close_page can only close tabs opened by the agent.');
    const tab = await chrome.tabs.get(id);
    await focus.place(tab, true, () => chrome.tabs.remove(id));
    if (await selectedFor(client) === id) await session().remove(selectionKey(client));
    return list ? listPages(client) : '';
  }
  async function screenshot(tab, preview = false) {
    let changed = false;
    const activated = ({ windowId, tabId }) => {
      if (windowId === tab.windowId && tabId !== tab.id) changed = true;
    };
    const verify = async () => {
      const current = await chrome.tabs.get(tab.id);
      if (changed || !current.active || current.windowId !== tab.windowId ||
          (preview === true && (current.url !== tab.url || current.pendingUrl || !visibleWebTab(current)))) throw new Error('The active tab changed during capture.');
    };
    chrome.tabs.onActivated.addListener(activated);
    try {
      await verify();
      const format = preview === true ? 'jpeg' : 'png';
      const data = await chrome.tabs.captureVisibleTab(tab.windowId, format === 'jpeg' ? { format, quality: 72 } : { format });
      await verify();
      const mimeType = 'image/' + format;
      return { text: `Screenshot of ${tab.url}`, images: [{ data: data.replace(`data:${mimeType};base64,`, ''), mimeType }] };
    } finally {
      chrome.tabs.onActivated.removeListener(activated);
    }
  }
  let nextCapture = 0;
  async function viewPage(args, options) {
    const { op, pageId } = args;
    if (op === 'open' || op === 'navigate') {
      if (!webUrl(args.url)) throw new Error('Invalid web address.');
      if (op === 'open') return JSON.stringify({ id: await createPage({ url: args.url }, options, false) });
    }
    await webTab(pageId);
    if (op === 'close') return closePage({ pageId }, options.client, false);
    if (['back', 'forward', 'reload', 'navigate'].includes(op)) {
      await navigate({ type: op, url: args.url, frame: args.frame }, options, pageId);
      return '';
    }
    if (!['frame', 'watch', 'tap', 'scroll', 'fill', 'key'].includes(op)) throw new Error('Invalid viewport action.');
    return workTab(options, async tab => {
      if (op !== 'frame' && op !== 'watch') {
        const perform = () => runInTab(tab.id, 'viewport', args);
        if (op === 'tap') await followNavigation(tab.id, perform, { click: true });
        else await perform();
        return '';
      }
      const wait = Math.max(0, nextCapture - Date.now());
      nextCapture = Date.now() + wait + 550;
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      const state = await runInTab(tab.id, 'viewport', { op: 'frame' });
      const image = await screenshot(tab, true);
      return { ...image, text: JSON.stringify({ ...describeTab(tab), ...state }) };
    }, { targetId: pageId, passive: op !== 'frame' });
  }
  async function evaluate(tab, args) {
    const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', args: [String(args.function ?? args.script ?? ''), `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`], func: async (source, run) => {
      const clicks = [], click = HTMLElement.prototype.click, dispatch = EventTarget.prototype.dispatchEvent;
      const queue = element => {
        if (!element.dataset.araraClick) element.dataset.araraClick = `${run}-${clicks.length}`;
        clicks.push(`[data-arara-click="${element.dataset.araraClick}"]`);
      };
      HTMLElement.prototype.click = function () { queue(this); };
      EventTarget.prototype.dispatchEvent = function (event) {
        if (event?.type === 'click' && this instanceof Element) { queue(this); return true; }
        return dispatch.call(this, event);
      };
      try { const value = await (0, eval)(`(${source})`)(); return { value: JSON.stringify(value) ?? 'undefined', clicks }; }
      catch (error) { return { error: String(error?.message ?? error), clicks }; }
      finally { HTMLElement.prototype.click = click; EventTarget.prototype.dispatchEvent = dispatch; }
    } });
    const outcome = result?.result ?? {}, clicks = Array.isArray(outcome.clicks) ? outcome.clicks : [];
    let replay = '';
    if (clicks.length) {
      replay = await followNavigation(tab.id, () => runInTab(tab.id, 'click', { elements: clicks.map(selector => ({ selector })), marked: true }), { click: true }).then(text => text.split('\n')[0], error => `Clicks: ${error.message}`);
      replay = `\nThe script's clicks were made afterwards by the cursor, one by one: ${replay}`;
    }
    if (outcome.error) throw new Error(outcome.error + replay);
    return String(outcome.value ?? 'undefined').slice(0, 40000) + replay;
  }
  async function device(tab, args) {
    const size = DEVICES[args.device === 'mobile' ? 'mobile' : 'desktop'];
    await chrome.windows.update(tab.windowId, { ...size, state: 'normal' });
    return `Window resized to ${size.width}×${size.height}.`;
  }
  async function inject(tabId) {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'MAIN', files: ['page-hooks.js'] }).catch(() => {});
    const results = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'ISOLATED', files: ['cursor.js', 'agent-dom.js', 'agent-input.js', 'agent.js'] });
    for (const result of results) if (result.error) throw new Error(result.error.message ?? String(result.error));
  }
  async function pageAction(tabId, action, args) {
    const [result] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'ISOLATED', args: [action, args], func: async (action, args) => {
      if (!globalThis.AraraPageAgent) return { missing: true };
      try { return { text: await globalThis.AraraPageAgent.run(action, args) }; }
      catch (error) { return { error: String(error?.message ?? error) }; }
    } });
    if (result?.error) throw new Error(result.error.message ?? String(result.error));
    if (!result?.result) throw new Error('The page action did not return a result. Check the page before retrying.');
    return result.result;
  }
  async function runInTab(tabId, action, args) {
    let reply = await pageAction(tabId, action, args);
    if (reply.missing) {
      await inject(tabId);
      await sendCursor(tabId);
      reply = await pageAction(tabId, action, args);
    }
    if (reply.missing) throw new Error('The page agent did not initialize.');
    if (reply.error) throw new Error(reply.error);
    return reply.text;
  }
  function inPage(action, args, options) {
    return workTab(options, tab => {
      const perform = () => runInTab(tab.id, action, args);
      return action === 'click' ? followNavigation(tab.id, perform, { click: true }) : perform();
    }, { passive: options.passive });
  }
  async function readCookies(url, hostname) {
    const queries = [{ url }, { domain: hostname }];
    const settled = await Promise.allSettled(queries.map(query => Promise.resolve().then(() => chrome.cookies.getAll(query))));
    if (settled.every(entry => entry.status === 'rejected')) throw new Error('export_session could not read cookies.');
    return mergeCookies(settled.map(entry => (entry.status === 'fulfilled' && Array.isArray(entry.value) ? entry.value : [])));
  }
  async function readLocalStorage(origin) {
    const tabs = await chrome.tabs.query({}).catch(() => []);
    const candidates = tabs
      .filter(tab => typeof tab?.id === 'number' && !tab.discarded && pageAllowed(tab.url) && httpUrl(tab.url)?.origin === origin)
      .sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
    for (const tab of candidates) {
      try {
        const results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => Object.fromEntries(Object.entries(localStorage)) });
        const entry = results?.[0];
        if (entry && !entry.error && entry.result && typeof entry.result === 'object' && !Array.isArray(entry.result)) return entry.result;
      } catch {}
    }
    return null;
  }
  async function exportSession(args) {
    const url = typeof args?.url === 'string' ? args.url : '';
    const parsed = httpUrl(url);
    if (!parsed) throw new Error('export_session needs an http(s) url.');
    const cookies = await readCookies(url, parsed.hostname);
    const localStorage = await readLocalStorage(parsed.origin);
    return JSON.stringify({ format: 'arara-session/1', url, origin: parsed.origin, cookies, localStorage });
  }
  chrome.tabs.onRemoved.addListener(id => {
    controlled.delete(id);
    void session().remove([ownershipKey(id), workWindowKey(id)]).catch(() => {});
  });
  chrome.tabs.onDetached?.addListener(id => {
    if (controlled.delete(id)) void sendCursor(id);
  });
  chrome.tabs.onZoomChange?.addListener(({ tabId }) => { if (controlled.has(tabId)) void sendCursor(tabId); });
  globalThis.AraraTabs = { setCursor, hello: stateFor, canReveal: (id, revealId) => typeof revealId === 'string' && controlled.get(id) === revealId, isControlling: id => controlled.has(id), workTab, listPages, navigate, newPage, selectPage, closePage, screenshot, viewPage, evaluate, device, inPage, exportSession };
})();
