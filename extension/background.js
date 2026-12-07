if (typeof importScripts === 'function') importScripts('updates.js', 'agent-tabs.js', 'agent-worker.js');
// let active, browserTab, handed, completed, workTab;
let polling, worker, agentRefusal;
const firefox = typeof globalThis.browser?.runtime?.getBrowserInfo === 'function';
const connectionError = (reason, message = reason) => Object.assign(new Error(chrome.i18n.getMessage(message)), { reason });
async function api(path, data) {
  const { connection } = await chrome.storage.local.get('connection');
  if (!connection) throw new Error(chrome.i18n.getMessage('connectFirst'));
  let response;
  try { response = await fetch(`http://127.0.0.1:${connection.port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${connection.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ worker, ...data }), signal: AbortSignal.timeout(12000) }); }
  catch { throw connectionError('ideDisconnected'); }
  if (response.status === 403) {
    await chrome.storage.local.remove(['connection']);
    throw connectionError('expiredCode', 'ideDisconnected');
  }
  if (!response.ok) throw connectionError('ideUnexpectedResponse', 'ideDisconnected');
  try { return await response.json(); }
  catch { throw connectionError('ideUnexpectedResponse', 'ideDisconnected'); }
}
// async function clearWork() {
//   active = null; browserTab = null; handed = null; completed = null;
//   await chrome.storage.session.remove(['active', 'browserTab', 'handed', 'completed']);
// }
// async function saveResult(id, result) {
//   completed = { id, result };
//   await chrome.storage.session.set({ completed });
// }
// async function bindings() {
//   const { conversationBindings = {}, workTabBinding } = await chrome.storage.local.get(['conversationBindings', 'workTabBinding']);
//   if (workTabBinding?.contextId && !conversationBindings[workTabBinding.contextId]) conversationBindings[workTabBinding.contextId] = workTabBinding;
//   return conversationBindings;
// }
// async function rememberWorkTab(tab, contextId) {
//   if (tab?.id && conversationUrl(tab.url)) {
//     const { workTabBinding } = await chrome.storage.local.get('workTabBinding');
//     const previousContext = workTabBinding?.id === tab.id && workTabBinding.url === tab.url ? workTabBinding.contextId : undefined;
//     const binding = { id: tab.id, url: tab.url, contextId: contextId ?? previousContext };
//     const conversationBindings = await bindings();
//     if (binding.contextId) conversationBindings[binding.contextId] = binding;
//     await chrome.storage.local.set({ workTabBinding: binding, conversationBindings });
//   }
// }
// const conversationUrl = url => /^https:\/\/chatgpt\.com\/(?:.*\/)?c\/[^/?#]+/.test(url ?? '');
// async function chatTabFor(job, binding) {
//   const home = 'https://chatgpt.com/';
//   const alive = id => id ? chrome.tabs.get(id).then(tab => tab?.url?.startsWith(home) ? tab : null, () => null) : null;
//   const bound = await alive(binding?.id);
//   if (bound && bound.url === binding.url) return { tab: bound, reuse: true };
//   const open = (await chrome.tabs.query({ url: `${home}*` }).catch(() => [])).filter(tab => tab.id && !tab.discarded);
//   const candidate = await alive(workTab) ?? bound ?? open.find(tab => !conversationUrl(tab.url));
//   if (!candidate) return { tab: await chrome.tabs.create({ url: binding?.url ?? home, active: false }), reuse: false };
//   const target = binding?.url ?? (job.kind === 'send' && job.contextId && conversationUrl(candidate.url) ? home : null);
//   if (!target || candidate.url === target) return { tab: candidate, reuse: true };
//   return { tab: await chrome.tabs.update(candidate.id, { url: target }), reuse: false };
// }
function poll() {
  return polling ??= runPoll().finally(() => { polling = null; });
}
async function runPoll() {
  try {
    await initialized;
    worker ??= (await chrome.storage.local.get('worker')).worker;
    if (!worker) { worker = crypto.randomUUID(); await chrome.storage.local.set({ worker }); }
    const version = chrome.runtime.getManifest().version;
    const update = await globalThis.AraraUpdates?.freshness(version, chrome.storage.local).catch(() => null);
    await chrome.storage.session.set({ outdated: update ? { current: version, latest: update.version, url: update.url, xpi: update.xpi } : null });
    const refusal = update ? chrome.i18n.getMessage('outdatedRefusal', [version, update.version]) : undefined;
    agentRefusal = refusal;
    // const { job, cancel, disconnected, agent, reload } = await api('/poll', { contexts: Object.keys(await bindings()), version, outdated: update ? { latest: update.version } : null });
    const { job, disconnected, agent, reload } = await api('/poll', { version, outdated: update ? { latest: update.version } : null });
    // if (reload === true && !active && !disconnected) {
    if (reload === true && !job && !disconnected) {
      const { connection } = await chrome.storage.local.get('connection');
      await chrome.storage.local.set({ reloadConnection: { connection, at: Date.now() } });
      chrome.runtime.reload();
      return { ok: true };
    }
    if (agent && !disconnected) {
      if (firefox) await chrome.alarms.create('agent', { when: Date.now() });
      else void globalThis.AraraAgent?.loop(api, refusal);
    }
//     if (completed && !disconnected) {
//       await api('/result', completed);
//       await clearWork();
//     }
//     if (cancel && active?.id === cancel) {
//       const tabId = browserTab;
//       await rememberWorkTab(await chrome.tabs.get(tabId).catch(() => null));
//       await clearWork();
//       if (tabId) {
//         await chrome.tabs.sendMessage(tabId, { type: 'cancel', id: cancel }).catch(() => {});
//       }
//     }
//     if (disconnected) { await clearWork(); await chrome.storage.local.remove(['connection']); throw connectionError('disconnectedByIde'); }
//     if (job && refusal) await api('/result', { id: job.id, result: { error: refusal } });
//     else if (job && active) await api('/result', { id: job.id, result: { error: chrome.i18n.getMessage('busy') } });
//     if (job && !active && !refusal) {
//       active = job; handed = null;
//       try {
//         const binding = job.kind === 'send' && job.contextId ? (await bindings())[job.contextId] : undefined;
//         const { tab, reuse } = await chatTabFor(job, binding);
//         if (job.kind === 'send') {
//           active = { ...job, prompt: binding ? job.prompt : (job.initialPrompt ?? job.prompt) };
//           delete active.initialPrompt;
//         }
//         browserTab = workTab = tab.id;
//         await chrome.storage.session.set({ active, browserTab, workTab });
//         if (reuse) await rememberWorkTab(tab);
//         if (reuse && tab.status !== 'loading') {
//           handed = job.id;
//           await chrome.storage.session.set({ handed });
//           await chrome.tabs.sendMessage(tab.id, { type: 'job', job: active }).then(receipt => {
//             if (receipt?.ok === false) throw new Error(chrome.i18n.getMessage('documentBusy'));
//           }).catch(async () => {
//             if (active?.id === job.id && !completed) await saveResult(job.id, { error: chrome.i18n.getMessage('noResponse') });
//           });
//         }
//       } catch { await saveResult(job.id, { error: chrome.i18n.getMessage('tabFailed') }); }
//     }
    if (disconnected) { await chrome.storage.local.remove(['connection']); throw connectionError('disconnectedByIde'); }
    if (job && typeof job.id === 'string') await api('/result', { id: job.id, result: { error: refusal ?? chrome.i18n.getMessage('chatgptDisabled') } });
    await chrome.storage.session.set({ connectionStatus: { ok: true, time: Date.now() } });
    return { ok: true };
  } catch (error) {
    const reason = error.reason;
    await chrome.storage.session.set({ connectionStatus: { ok: false, time: Date.now(), ...(reason && { reason }) } });
    return { ok: false, error: error.message, ...(reason && { reason }) };
  }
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
  if (fromPopup && message.type === 'connect') {
    void (async () => {
      const connection = message.connection;
      if (!connection || !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535 || !/^[\w-]{40,100}$/.test(connection.token)) return reply({ ok: false, reason: 'invalidCode', error: chrome.i18n.getMessage('invalidCode') });
      await polling;
//       const previous = (await chrome.storage.local.get('connection')).connection;
//       if (active && (previous?.port !== connection.port || previous?.token !== connection.token)) return reply({ ok: false, reason: 'stopFirst', error: chrome.i18n.getMessage('stopFirst') });
      await chrome.storage.local.set({ connection });
      reply(await poll());
    })().catch(error => reply({ ok: false, error: error.message }));
    return;
  }
  if (fromPopup && message.type === 'disconnect') {
    void (async () => {
      await polling;
//       if (active) {
//         await chrome.tabs.sendMessage(browserTab, { type: 'cancel', id: active.id }).catch(() => {});
//         await api('/result', { id: active.id, result: { error: chrome.i18n.getMessage('userDisconnected') } }).catch(() => {});
//       }
//       await clearWork();
      await chrome.storage.local.remove(['connection']);
      await chrome.storage.session.remove(['connectionStatus']);
      reply({ ok: true });
    })().catch(() => reply({ ok: false }));
    return;
  }
  if (sender.tab && message.type === 'agentHello') { void Promise.resolve(globalThis.AraraTabs?.hello(sender.tab.id) ?? { active: false }).then(reply, () => reply({ active: false })); return; }
  if (sender.tab && message.type === 'agentCursor') {
    void globalThis.AraraTabs?.setCursor({ active: true, tabId: sender.tab.id, x: Number(message.x) || 0, y: Number(message.y) || 0, action: String(message.action ?? 'move'), label: chrome.i18n.getMessage('agentWorking') }).then(() => reply({ ok: true }));
    return;
  }
//   if (sender.url?.startsWith('https://chatgpt.com/') && sender.tab?.id === browserTab && active) {
//     if (message.type === 'ready') {
//       if (handed === active.id) {
//         reply({ job: null });
//         if (!completed) void saveResult(active.id, { error: chrome.i18n.getMessage('reloaded') }).then(() => poll());
//       } else {
//         handed = active.id;
//         chrome.storage.session.set({ handed }).then(() => reply({ job: active }));
//       }
//       return true;
//     }
//     if (message.type === 'progress' && message.id === active.id && !completed && typeof message.text === 'string') {
//       api('/progress', { id: active.id, text: message.text }).then(() => reply({ ok: true })).catch(() => reply({ ok: false }));
//       return true;
//     }
//     if (message.type === 'submitted' && message.id === active.id && active.kind === 'send' && !completed) {
//       const contextId = active.contextId;
//       chrome.tabs.get(workTab).then(tab => rememberWorkTab(tab, contextId))
//         .then(() => reply({ ok: true })).catch(() => reply({ ok: false }));
//       return true;
//     }
//     if (message.type === 'result' && message.id === active.id && !completed) {
//       const contextId = !message.result?.error && typeof message.result?.text === 'string' ? active.contextId : undefined;
//       saveResult(active.id, message.result).then(async () => {
//         await rememberWorkTab(await chrome.tabs.get(workTab).catch(() => null), contextId);
//         reply({ ok: true }); void poll();
//       }).catch(() => reply({ ok: false }));
//       return true;
//     }
//   }
  reply({ job: null, ok: false });
  }).catch(() => reply({ ok: false }));
  return true;
});
// chrome.tabs.onRemoved.addListener(tabId => {
//   void initialized.then(() => { if (tabId === browserTab && active && !completed) void saveResult(active.id, { error: chrome.i18n.getMessage('tabClosed') }).then(() => poll()); });
// });
const initialized = (async () => {
  const { reloadConnection } = await chrome.storage.local.get('reloadConnection');
  if (reloadConnection) {
    await chrome.storage.local.remove('reloadConnection');
    if (reloadConnection.connection && Date.now() - reloadConnection.at < 120000) await chrome.storage.local.set({ connection: reloadConnection.connection });
  }
//   const saved = await chrome.storage.session.get(['active', 'browserTab', 'handed', 'completed', 'workTab']);
//   active = saved.active; browserTab = saved.browserTab; handed = saved.handed; completed = saved.completed; workTab = saved.workTab;
//   if (!workTab) {
//     const { workTabBinding } = await chrome.storage.local.get('workTabBinding');
//     const tab = workTabBinding?.id ? await chrome.tabs.get(workTabBinding.id).catch(() => null) : null;
//     if (tab?.url === workTabBinding?.url && conversationUrl(tab?.url)) {
//       workTab = tab.id;
//       await chrome.storage.session.set({ workTab });
//     }
//   }
  await chrome.alarms.create('poll', { periodInMinutes: 0.5 });
})();
void initialized.then(() => poll());
chrome.alarms.onAlarm.addListener(alarm => poll().then(() => alarm.name === 'agent' ? globalThis.AraraAgent?.loop(api, agentRefusal) : undefined));
chrome.runtime.onInstalled?.addListener(() => void initialized.then(() => poll()));
chrome.runtime.onStartup?.addListener(() => void initialized.then(() => poll()));
setInterval(() => void poll(), 1000);
