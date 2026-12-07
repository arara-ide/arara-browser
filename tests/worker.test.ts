import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
const source = readFileSync('extension/background.js', 'utf8');

async function fixture(failReceipt = false, workTabBinding?: { id: number; url: string; contextId?: string }, extra: { update?: { version: string; url: string }; reload?: boolean; firefox?: boolean } = {}) {
  const session = new Map<string, unknown>();
  const local = new Map<string, unknown>([['worker', 'worker-1'], ['connection', { port: 12345, token: 'test-token' }]]);
  if (workTabBinding) local.set('workTabBinding', workTabBinding);
  const store = (values: Map<string, unknown>) => ({
    get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, values.get(k)])),
    set: async (data: Record<string, unknown>) => { for (const [k, value] of Object.entries(data)) values.set(k, value); },
    remove: async (keys: string[]) => { for (const key of keys) values.delete(key); },
  });
  let listener!: (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;
  let tick!: () => void;
  let first = true;
  const job = { id: 'request-1', kind: 'send', prompt: 'Test', model: 'Thinking' };
  const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    if (String(url).endsWith('/poll')) {
      const next = first && !extra.reload ? job : null; first = false;
      return Response.json({ job: next, cancel: null, ...(extra.reload ? { reload: true } : {}) });
    }
    if (failReceipt) { failReceipt = false; throw new Error('temporary receipt failure'); }
    return Response.json({ acknowledged: JSON.parse(init?.body as string).id });
  });
  const updateTab = vi.fn(async () => ({ id: 7 }));
  const createTab = vi.fn(async () => ({ id: 7 }));
  const chrome = {
    i18n: { getMessage: (key: string, values: string[] | string = []) => String(JSON.parse(readFileSync("extension/_locales/pt_BR/messages.json", "utf8"))[key]?.message ?? key).replace(/\$(\d)/g, (_, n) => [values].flat()[Number(n) - 1] ?? '') },
    storage: { session: store(session), local: store(local) },
    tabs: { create: createTab, query: vi.fn(async () => []), get: vi.fn(async (id: number) => ({ id, url: 'https://chatgpt.com/c/test' })), update: updateTab, sendMessage: vi.fn(async () => {}), remove: vi.fn(async () => {}), onRemoved: { addListener: vi.fn() } },
    runtime: { onMessage: { addListener: (fn: typeof listener) => { listener = fn; } }, getManifest: () => ({ version: '0.2.0' }), reload: vi.fn() },
    alarms: { create: vi.fn(async () => {}), onAlarm: { addListener: vi.fn() } },
  };
  const AraraUpdates = { freshness: async () => extra.update ?? null };
  const agent = { loop: vi.fn(async (..._args: unknown[]) => {}) };
  const browser = extra.firefox ? { runtime: { getBrowserInfo: vi.fn() } } : undefined;
  runInNewContext(source, { chrome, browser, fetch: request, crypto: webcrypto, AbortSignal, AraraUpdates, AraraAgent: agent, setInterval: (fn: () => void) => { tick = fn; } });
  if (!extra.reload) await vi.waitFor(() => expect(session.get('connectionStatus')).toMatchObject({ ok: true }));
  const send = (message: unknown, tabId = 7) => new Promise<unknown>(resolve => listener(message, { tab: { id: tabId }, url: 'https://chatgpt.com/' }, resolve));
  return { chrome, agent, job, send, tick, request, session, local, createTab, updateTab, removeTab: chrome.tabs.remove, sendMessage: chrome.tabs.sendMessage, getTab: chrome.tabs.get, popup: (message: unknown) => new Promise<any>(resolve => listener(message, {}, resolve)) };
}
describe('Firefox background lifetime', () => {
  it('starts Firefox actions from a browser event and keeps the event pending until the action ends', async () => {
    const f = await fixture(false, undefined, { firefox: true });
    await vi.waitFor(() => expect(f.session.get('connectionStatus')).toMatchObject({ ok: true }));
    f.request.mockResolvedValueOnce(Response.json({ job: null, cancel: null, agent: true }));
    f.tick();
    await vi.waitFor(() => expect(f.chrome.alarms.create).toHaveBeenCalledWith('agent', { when: expect.any(Number) }));
    expect(f.agent.loop).not.toHaveBeenCalled();
    let finish!: () => void;
    f.agent.loop.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const alarm = f.chrome.alarms.onAlarm.addListener.mock.calls[0][0] as (alarm: { name: string }) => Promise<unknown>;
    let ended = false;
    const work = alarm({ name: 'agent' }).then(() => { ended = true; });
    await vi.waitFor(() => expect(f.agent.loop).toHaveBeenCalledTimes(1));
    expect(ended).toBe(false);
    finish();
    await work;
    expect(ended).toBe(true);
  });
  it('keeps Chromium actions in the existing polling flow', async () => {
    const f = await fixture();
    await vi.waitFor(() => expect(f.session.get('connectionStatus')).toMatchObject({ ok: true }));
    f.request.mockResolvedValueOnce(Response.json({ job: null, cancel: null, agent: true }));
    f.tick();
    await vi.waitFor(() => expect(f.agent.loop).toHaveBeenCalledTimes(1));
    expect(f.chrome.alarms.create.mock.calls.some(([name]) => name === 'agent')).toBe(false);
  });
});
describe('outdated extension and self-update', () => {
  it('serves the popup through the same background release cache and reports cached failures', async () => {
    const f = await fixture();
    expect(await f.popup({ type: 'releaseCheck' })).toEqual({ update: null, failed: false });
    f.local.set('releaseCheck', { failed: true });
    expect(await f.popup({ type: 'releaseCheck' })).toEqual({ update: null, failed: true });
    expect(await f.send({ type: 'releaseCheck' })).toMatchObject({ ok: false });
  });
  it('refuses work while a newer release exists, tells the IDE the version and shows it in the popup', async () => {
    const f = await fixture(false, undefined, { update: { version: '0.3.0', url: 'https://github.com/arara-ide/arara-browser/releases/download/v0.3.0/arara-browser-0.3.0.zip' } });
    await vi.waitFor(() => expect(f.request.mock.calls.some(([url]) => String(url).endsWith('/result'))).toBe(true));
    const poll = JSON.parse(f.request.mock.calls.find(([url]) => String(url).endsWith('/poll'))![1]!.body as string);
    expect(poll).toMatchObject({ version: '0.2.0', outdated: { latest: '0.3.0' } });
    const result = JSON.parse(f.request.mock.calls.find(([url]) => String(url).endsWith('/result'))![1]!.body as string);
    expect(result.result.error).toContain('0.3.0');
    expect(f.session.get('active')).toBeUndefined();
    expect(f.session.get('outdated')).toMatchObject({ current: '0.2.0', latest: '0.3.0' });
    expect(f.createTab).not.toHaveBeenCalled();
  });
  it('reloads itself when the IDE replaced the files and keeps the pairing across the reload', async () => {
    const f = await fixture(false, undefined, { reload: true });
    await vi.waitFor(() => expect(f.chrome.runtime.reload).toHaveBeenCalled());
    expect(f.local.get('reloadConnection')).toMatchObject({ connection: { port: 12345, token: 'test-token' } });
  });
});
describe('browser worker delivery', () => {
//   it('initializes each context once and keeps subsequent prompts incremental', async () => {
//     const f = await fixture();
//     await f.send({ type: 'ready' });
//     await f.send({ type: 'result', id: f.job.id, result: { text: 'Done' } });
//     await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     for (const [id, contextId, prompt, expected] of [
//       ['setup', 'conversation-a', 'opa', 'Instruções iniciais'],
//       ['next', 'conversation-a', 'lista os arquivos', 'lista os arquivos'],
//       ['tools', 'conversation-a', 'Resultados das ferramentas: src/', 'Resultados das ferramentas: src/'],
//       ['new-context', 'conversation-b', 'outro pedido', 'Instruções iniciais'],
//       ['return-context', 'conversation-a', 'voltei', 'voltei'],
//     ]) {
//       const job = { id, kind: 'send', contextId, initialPrompt: 'Instruções iniciais', prompt };
//       f.request.mockResolvedValueOnce(Response.json({ job, cancel: null })); f.tick();
//       await vi.waitFor(() => expect(f.session.get('active')).toEqual({ id, kind: 'send', contextId, prompt: expected }));
//       if (id === 'setup' || id === 'new-context') {
//         expect(await f.send({ type: 'ready' })).toMatchObject({ job: { prompt: expected } });
//       } else {
//         expect(f.sendMessage).toHaveBeenCalledWith(7, { type: 'job', job: { id, kind: 'send', contextId, prompt: expected } });
//       }
//       await f.send({ type: 'submitted', id });
//       expect(f.local.get('workTabBinding')).toMatchObject({ id: 7, contextId });
//       await f.send({ type: 'result', id, result: { text: 'Done' } });
//       await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     }
//     expect(f.updateTab).toHaveBeenCalledTimes(2);
//     expect(f.updateTab).toHaveBeenCalledWith(7, { url: 'https://chatgpt.com/' });
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//     expect(Object.keys(f.local.get('conversationBindings') as object)).toEqual(['conversation-a', 'conversation-b']);
//   });
//   it('routes different IDE conversations through the same tab and returns to the original conversation', async () => {
//     const f = await fixture();
//     await f.send({ type: 'ready' });
//     await f.send({ type: 'result', id: f.job.id, result: { text: 'Done' } });
//     await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     const urls = new Map<number, string>([[7, 'https://chatgpt.com/c/test']]);
//     f.getTab.mockImplementation(async id => ({ id, url: urls.get(id) }));
//     f.updateTab.mockImplementation((async (id: number, { url }: { url: string }) => { urls.set(id, url); return { id, url }; }) as never);
//     for (const [id, contextId, tabId, fresh, landed] of [
//       ['first', 'a', 7, true, 'https://chatgpt.com/c/chat-a'], ['second', 'b', 7, true, 'https://chatgpt.com/c/chat-b'], ['return', 'a', 7, true, 'https://chatgpt.com/c/chat-a'],
//     ] as const) {
//       const job = { id, kind: 'send', contextId, prompt: 'Next', initialPrompt: 'Setup' };
//       f.request.mockResolvedValueOnce(Response.json({ job, cancel: null })); f.tick();
//       await vi.waitFor(() => expect(f.session.get('browserTab')).toBe(tabId));
//       expect(await f.send({ type: 'ready' }, tabId)).toMatchObject({ job: { prompt: id === 'return' ? 'Next' : 'Setup' } });
//       urls.set(tabId, landed);
//       await f.send({ type: 'submitted', id }, tabId);
//       await f.send({ type: 'result', id, result: { text: 'Done' } }, tabId);
//       await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     }
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//     expect(f.updateTab).toHaveBeenLastCalledWith(7, { url: 'https://chatgpt.com/c/chat-a' });
//     expect(f.local.get('conversationBindings')).toMatchObject({
//       a: { id: 7, url: 'https://chatgpt.com/c/chat-a' }, b: { id: 7, url: 'https://chatgpt.com/c/chat-b' },
//     });
//   });
//   it('restores the same conversation after extension reload clears session storage', async () => {
//     const f = await fixture(false, { id: 7, url: 'https://chatgpt.com/c/test' });
//     await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledWith(7, { type: 'job', job: f.job }));
//     expect(f.createTab).not.toHaveBeenCalled();
//     expect(f.updateTab).not.toHaveBeenCalled();
//     expect(f.session.get('workTab')).toBe(7);
//   });
//   it('reopens a saved context after its tab closes without resending setup', async () => {
//     const f = await fixture(false, { id: 7, url: 'https://chatgpt.com/c/test', contextId: 'saved' });
//     await f.send({ type: 'result', id: f.job.id, result: { text: 'Done' } });
//     await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     f.getTab.mockRejectedValue(new Error('Tab closed'));
//     const job = { id: 'resume', kind: 'send', contextId: 'saved', prompt: 'Continue', initialPrompt: 'Full history' };
//     f.request.mockResolvedValueOnce(Response.json({ job, cancel: null })); f.tick();
//     await vi.waitFor(() => expect(f.createTab).toHaveBeenCalledWith({ url: 'https://chatgpt.com/c/test', active: false }));
//     expect(await f.send({ type: 'ready' })).toMatchObject({ job: { prompt: 'Continue' } });
//     const polls = f.request.mock.calls.filter(([url]) => String(url).endsWith('/poll'));
//     expect(JSON.parse(polls.at(-1)![1]?.body as string).contexts).toContain('saved');
//   });
//   it('uses an open ChatGPT home tab for model discovery instead of opening another tab', async () => {
//     const g = await fixture();
//     expect(g.createTab).toHaveBeenCalledTimes(1);
//     (g.chrome.tabs.query as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 5, url: 'https://chatgpt.com/' }]);
//     g.getTab.mockImplementation(async (id: number) => id === 5 ? { id, url: 'https://chatgpt.com/', status: 'complete' } : Promise.reject(new Error('gone')));
//     await g.send({ type: 'result', id: g.job.id, result: { text: 'Done' } });
//     await vi.waitFor(() => expect(g.session.has('active')).toBe(false));
//     const job = { id: 'models', kind: 'models' };
//     g.request.mockResolvedValueOnce(Response.json({ job, cancel: null })); g.tick();
//     await vi.waitFor(() => expect(g.sendMessage).toHaveBeenCalledWith(5, { type: 'job', job }));
//     expect(g.createTab).toHaveBeenCalledTimes(1);
//     expect(g.updateTab).not.toHaveBeenCalled();
//   });
//   it('does not restore a tab whose URL no longer matches the saved conversation', async () => {
//     const f = await fixture(false, { id: 7, url: 'https://chatgpt.com/c/another-conversation' });
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//     expect(f.sendMessage).not.toHaveBeenCalled();
//   });
//   it('forwards revisions only from its active job without completing or resending it', async () => {
//     const f = await fixture();
//     await f.send({ type: 'ready' });
//     expect(await f.send({ type: 'progress', id: 'old', text: 'Ignored' })).toMatchObject({ ok: false });
//     expect(await f.send({ type: 'progress', id: f.job.id, text: 'Partial' })).toMatchObject({ ok: true });
//     const progress = f.request.mock.calls.filter(([url]) => String(url).endsWith('/progress'));
//     expect(progress).toHaveLength(1);
//     expect(JSON.parse(progress[0][1]?.body as string)).toMatchObject({ id: f.job.id, text: 'Partial' });
//     expect(f.session.has('active')).toBe(true);
//     expect(f.session.has('completed')).toBe(false);
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//   });
//   it('never dispatches a prompt again after a page reload', async () => {
//     const f = await fixture();
//     expect(await f.send({ type: 'ready' })).toMatchObject({ job: f.job });
//     expect(await f.send({ type: 'ready' })).toMatchObject({ job: null });
//     await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//     const receipts = f.request.mock.calls.filter(([url]) => String(url).endsWith('/result'));
//     expect(receipts).toHaveLength(1);
//     expect(JSON.parse(receipts[0][1]?.body as string).result.error).toContain('Nenhuma mensagem foi reenviada');
//   });
  it('rejects a legacy ChatGPT job without touching any tabs or saving work', async () => {
    const binding = { id: 7, url: 'https://chatgpt.com/c/saved' };
    const f = await fixture(false, binding);
    const receipt = f.request.mock.calls.find(([url]) => String(url).endsWith('/result'));
    expect(JSON.parse(receipt![1]!.body as string)).toEqual({
      worker: 'worker-1', id: f.job.id, result: { error: 'A integração com o ChatGPT está desativada.' },
    });
    expect(await f.send({ type: 'ready' })).toEqual({ job: null, ok: false });
    expect(f.chrome.tabs.get).not.toHaveBeenCalled();
    expect(f.createTab).not.toHaveBeenCalled();
    expect(f.updateTab).not.toHaveBeenCalled();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.session.get('active')).toBeUndefined();
    expect(f.local.get('workTabBinding')).toEqual(binding);
    expect(JSON.parse(f.request.mock.calls[0][1]!.body as string)).not.toHaveProperty('contexts');
  });
  it('keeps the pairing in local storage so it survives a browser restart, and forgets it when the IDE rejects it', async () => {
    const f = await fixture();
    expect(f.local.get('connection')).toMatchObject({ token: 'test-token' });
    f.request.mockImplementation(async () => new Response('', { status: 403 }));
    await vi.waitFor(() => { f.tick(); expect(f.local.has('connection')).toBe(false); });
  });
//   it('retries a stored receipt after a network failure without sending again', async () => {
//     const f = await fixture(true);
//     await f.send({ type: 'ready' });
//     expect(await f.send({ type: 'result', id: f.job.id, result: { text: 'Answer' } })).toMatchObject({ ok: true });
//     await vi.waitFor(() => expect(f.request.mock.calls.filter(([url]) => String(url).endsWith('/result'))).toHaveLength(1));
//     f.tick();
//     await vi.waitFor(() => expect(f.session.has('completed')).toBe(false));
//     expect(f.request.mock.calls.filter(([url]) => String(url).endsWith('/result'))).toHaveLength(2);
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//     expect(f.local.get('connection')).toMatchObject({ token: 'test-token' });
//     expect(f.session.has('connection')).toBe(false);
//   });
//   it('discovers models repeatedly in the existing page without navigating it', async () => {
//     const f = await fixture();
//     await f.send({ type: 'ready' });
//     await f.send({ type: 'result', id: f.job.id, result: { text: 'Done' } });
//     await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     for (const id of ['models-1', 'models-2']) {
//       const job = { id, kind: 'models' };
//       f.request.mockResolvedValueOnce(Response.json({ job, cancel: null }));
//       f.tick();
//       await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledWith(7, { type: 'job', job }));
//       await f.send({ type: 'result', id, result: { models: [] } });
//       await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     }
//     expect(f.updateTab).not.toHaveBeenCalled();
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//   });
//   it('reuses only its dedicated ChatGPT tab for the next step', async () => {
//     const f = await fixture();
//     await f.send({ type: 'ready' });
//     await f.send({ type: 'result', id: f.job.id, result: { text: 'Done' } });
//     await vi.waitFor(() => expect(f.session.has('active')).toBe(false));
//     f.request.mockResolvedValueOnce(Response.json({ job: { ...f.job, id: 'second' }, cancel: null }));
//     f.tick();
//     await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledWith(7, { type: 'job', job: { ...f.job, id: 'second' } }));
//     expect(f.updateTab).not.toHaveBeenCalled();
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//   });
//   it('keeps the conversation tab after cancellation and delivers the next prompt there', async () => {
//     const f = await fixture();
//     await f.send({ type: 'ready' });
//     f.request.mockResolvedValueOnce(Response.json({ job: null, cancel: f.job.id }));
//     f.tick();
//     await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledWith(7, { type: 'cancel', id: f.job.id }));
//     expect(f.session.get('workTab')).toBe(7);
//     expect(f.removeTab).not.toHaveBeenCalled();
//     const job = { ...f.job, id: 'after-cancel' };
//     f.request.mockResolvedValueOnce(Response.json({ job, cancel: null }));
//     f.tick();
//     await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledWith(7, { type: 'job', job }));
//     expect(f.createTab).toHaveBeenCalledTimes(1);
//     expect(f.updateTab).not.toHaveBeenCalled();
//   });
  it('reports a failed connection instead of claiming success', async () => {
    const f = await fixture();
    await f.popup({ type: 'disconnect' });
    f.request.mockResolvedValue(new Response('', { status: 403 }));
    const reply = await f.popup({ type: 'connect', connection: { port: 12345, token: 'a'.repeat(43) } });
    expect(reply.ok).toBe(false);
    expect(reply.error).toContain('não está conectada');
    expect(reply.reason).toBe('expiredCode');
    expect(f.session.get('connectionStatus')).toMatchObject({ ok: false, reason: 'expiredCode' });
    f.request.mockRejectedValue(new TypeError('Failed to fetch'));
    const offline = await f.popup({ type: 'connect', connection: { port: 12345, token: 'a'.repeat(43) } });
    expect(offline.ok).toBe(false);
    expect(offline.error).toBe('A IDE não está conectada.');
    expect(offline.reason).toBe('ideDisconnected');
  });

});
