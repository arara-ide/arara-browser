if (typeof importScripts === 'function') importScripts('updates.js', 'agent-focus.js', 'agent-tabs.js', 'agent-worker.js');
const HUB_PORTS = [47317, 47318, 47319, 47320, 47321];
const HUB_PROTOCOL = 'arara-browser-hub/1';
const POLL_WAIT_MS = 8000, RETRY_MS = 2000;
const firefox = typeof globalThis.browser?.runtime?.getBrowserInfo === 'function';
let hub, worker, polling, retry, agentRefusal, orphans, flushing;
const pending = [], inFlight = new Set(), outbox = new Map();
const validPort = port => Number.isInteger(port) && port > 1023 && port < 65536;

function browserName() {
  if (firefox) return 'Firefox';
  const brands = (globalThis.navigator?.userAgentData?.brands ?? []).map(entry => entry.brand);
  if (globalThis.navigator?.brave || brands.includes('Brave')) return 'Brave';
  if (brands.includes('Microsoft Edge')) return 'Edge';
  if (brands.includes('Opera')) return 'Opera';
  if (brands.includes('Google Chrome')) return 'Chrome';
  return 'Chromium';
}

async function hubPorts() {
  const { hubPorts: custom } = await chrome.storage.local.get('hubPorts');
  return Array.isArray(custom) && custom.length && custom.every(validPort) ? custom : HUB_PORTS;
}

async function isHub(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/arara/hello`, { signal: AbortSignal.timeout(1500) });
    const hello = response.ok ? await response.json() : null;
    return hello?.app === 'arara-code' && hello?.protocol === HUB_PROTOCOL;
  } catch { return false; }
}

async function findHub() {
  for (const port of await hubPorts()) if (await isHub(port)) return port;
  return undefined;
}

async function post(path, data, wait = 0) {
  const response = await fetch(`http://127.0.0.1:${hub}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ worker, ...data }), signal: AbortSignal.timeout(wait + 12000) });
  if (!response.ok) throw new Error(`Arara Code answered ${response.status}.`);
  return response.json();
}

const unfinished = () => [...new Set([...inFlight, ...outbox.keys()])];
const remember = () => chrome.storage.session.set({ inFlight: unfinished() });
let connectionSession;
async function sessionId() {
  if (connectionSession) return connectionSession;
  const { connectionSession: saved } = await chrome.storage.session.get('connectionSession');
  connectionSession = typeof saved === 'string' ? saved : crypto.randomUUID();
  if (saved !== connectionSession) await chrome.storage.session.set({ connectionSession });
  return connectionSession;
}

function flush() {
  return flushing ??= (async () => {
    while (hub && outbox.size) {
      const [id, result] = outbox.entries().next().value;
      await post('/browser/result', { id, result });
      outbox.delete(id);
    }
  })().catch(() => {}).finally(() => { flushing = null; });
}

async function report(id, result) {
  outbox.set(id, result);
  await flush();
}

async function run(command) {
  try { await globalThis.AraraAgent?.handle(command, report, agentRefusal); }
  finally { inFlight.delete(command.id); await remember().catch(() => {}); }
}

async function dispatch(commands) {
  const fresh = (Array.isArray(commands) ? commands : []).filter(command => command && typeof command.id === 'string' && !inFlight.has(command.id));
  if (!fresh.length) return;
  for (const command of fresh) inFlight.add(command.id);
  await remember();
  if (firefox) {
    pending.push(...fresh);
    void chrome.alarms.create('agent', { when: Date.now() });
  } else for (const command of fresh) void run(command);
}

async function drain() {
  await Promise.all(pending.splice(0).map(run));
}

async function reportOrphans() {
  orphans ??= ((await chrome.storage.session.get('inFlight')).inFlight ?? []).filter(id => typeof id === 'string' && !inFlight.has(id));
  for (const id of orphans.splice(0)) outbox.set(id, { error: chrome.i18n.getMessage('actionInterrupted'), uncertain: true });
  await flush();
  await remember();
}

async function setStatus(status) {
  await chrome.storage.session.set({ connectionStatus: { ...status, time: Date.now() } });
}

function poll() {
  return polling ??= runPoll().finally(() => { polling = null; });
}

async function runPoll() {
  clearTimeout(retry);
  let wait = 0;
  try {
    await initialized;
    worker ??= (await chrome.storage.local.get('worker')).worker;
    if (!worker) { worker = crypto.randomUUID(); await chrome.storage.local.set({ worker }); }
    const version = chrome.runtime.getManifest().version;
    const update = await globalThis.AraraUpdates?.freshness(version, chrome.storage.local).catch(() => null);
    await chrome.storage.session.set({ outdated: update ? { current: version, latest: update.version, url: update.url, xpi: update.xpi } : null });
    agentRefusal = update ? chrome.i18n.getMessage('outdatedRefusal', [version, update.version]) : undefined;
    hub ??= await findHub();
    if (!hub) throw new Error('searching');
    await reportOrphans();
    await setStatus({ ok: true, ides: (await chrome.storage.session.get('connectionStatus')).connectionStatus?.ides ?? 1 });
    wait = POLL_WAIT_MS;
    const started = Date.now();
    const reply = await post('/browser/poll', { name: browserName(), version, outdated: update ? { latest: update.version } : null, wait, running: unfinished(), session: await sessionId() });
    if (reply?.reload === true && !globalThis.AraraAgent?.busy) { chrome.runtime.reload(); return { ok: true }; }
    await setStatus({ ok: true, ides: Number.isInteger(reply?.ides) && reply.ides > 0 ? reply.ides : 1 });
    if (Array.isArray(reply?.active)) {
      for (const client of reply.active) if (typeof client === 'string') globalThis.AraraAgent?.keepAlive(client);
    }
    if (Array.isArray(reply?.finished)) {
      for (const client of reply.finished) if (typeof client === 'string') void globalThis.AraraAgent?.finish(client);
    }
    await dispatch(reply?.commands);
    schedule(reply?.commands?.length || Date.now() - started >= 1000 ? 0 : 1000);
    return { ok: true };
  } catch {
    if (hub && !globalThis.AraraAgent?.busy) void globalThis.AraraTabs?.setCursor({ active: false });
    hub = undefined;
    await setStatus({ ok: false }).catch(() => {});
    schedule(RETRY_MS);
    return { ok: false };
  }
}

function schedule(delay) {
  clearTimeout(retry);
  retry = setTimeout(() => void poll(), delay);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  void initialized.then(() => {
    const fromPopup = !sender.tab || sender.url === chrome.runtime.getURL?.('popup.html');
    if (fromPopup && message.type === 'releaseCheck') {
      void (async () => {
        const update = await globalThis.AraraUpdates.freshness(chrome.runtime.getManifest().version, chrome.storage.local);
        const { releaseCheck } = await chrome.storage.local.get('releaseCheck');
        reply({ update, failed: releaseCheck?.failed === true });
      })().catch(() => reply({ update: null, failed: true }));
      return;
    }
    if (fromPopup && message.type === 'wake') { void poll().then(reply, () => reply({ ok: false })); return; }
    if (sender.tab && message.type === 'agentHello') { void Promise.resolve(globalThis.AraraTabs?.hello(sender.tab.id) ?? { active: false }).then(reply, () => reply({ active: false })); return; }
    if (message.type === 'agentReveal') {
      if (!hub || sender.frameId !== 0 || !globalThis.AraraTabs?.canReveal(sender.tab?.id, message.id)) { reply({ ok: false }); return; }
      void post('/browser/reveal', { id: message.id }).then(reply, () => reply({ ok: false }));
      return;
    }
    if (sender.tab && message.type === 'agentDelay' && globalThis.AraraTabs?.isControlling(sender.tab.id)) {
      setTimeout(() => reply({ ok: true }), Math.max(0, Math.min(1000, Number(message.ms) || 0)));
      return;
    }
    reply({ ok: false });
  }).catch(() => reply({ ok: false }));
  return true;
});

const initialized = (async () => {
  await chrome.storage.local.remove(['connection', 'reloadConnection']);
  await chrome.alarms.create('poll', { periodInMinutes: 0.5 });
})();
void initialized.then(() => poll());
chrome.alarms.onAlarm.addListener(alarm => alarm.name === 'agent' ? drain() : poll());
chrome.runtime.onInstalled?.addListener(() => void initialized.then(() => poll()));
chrome.runtime.onStartup?.addListener(() => void initialized.then(() => poll()));
setInterval(() => void poll(), 1000);
