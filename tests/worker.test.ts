import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
const source = readFileSync('extension/background.js', 'utf8');
const HELLO = { app: 'arara-code', protocol: 'arara-browser-hub/1' };

type Hub = { port: number; hello?: unknown; polls?: Array<Record<string, unknown>>; fail?: boolean; ides?: number };

async function fixture(options: { hubs?: Hub[]; update?: { version: string; url: string }; firefox?: boolean; brands?: string[]; inFlight?: string[]; hold?: boolean; controlling?: boolean; connectionSession?: string } = {}) {
  const session = new Map<string, unknown>([...(options.inFlight ? [['inFlight', options.inFlight] as const] : []), ...(options.connectionSession ? [['connectionSession', options.connectionSession] as const] : [])]);
  const local = new Map<string, unknown>([['worker', 'worker-1'], ['connection', { port: 12345, token: 'old-token' }]]);
  const store = (values: Map<string, unknown>) => ({
    get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, values.get(k)])),
    set: async (data: Record<string, unknown>) => { for (const [k, value] of Object.entries(data)) values.set(k, value); },
    remove: async (keys: string | string[]) => { for (const key of [keys].flat()) values.delete(key); },
  });
  const hubs = options.hubs ?? [{ port: 47317, hello: HELLO }];
  const results: Array<{ port: number; body: Record<string, unknown> }> = [];
  const polls: Array<{ port: number; body: Record<string, unknown> }> = [];
  const request = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    const { port, pathname } = new URL(String(url));
    const hub = hubs.find(item => item.port === Number(port));
    if (!hub || hub.fail) throw new TypeError('Failed to fetch');
    if (pathname === '/arara/hello') return Response.json(hub.hello ?? {});
    const body = JSON.parse(init?.body as string);
    if (pathname === '/browser/poll') {
      polls.push({ port: Number(port), body });
      const next = hub.polls?.shift();
      if (!next) await new Promise(resolve => setTimeout(resolve, 20));
      return Response.json(next ?? { commands: [], ides: hub.ides ?? 1 });
    }
    if (pathname === '/browser/reveal') return Response.json({ ok: true });
    if (pathname === '/browser/result') { results.push({ port: Number(port), body }); return Response.json({}); }
    return new Response('', { status: 404 });
  });
  let listener!: (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;
  let alarm!: (alarm: { name: string }) => Promise<unknown>;
  const chrome = {
    i18n: { getMessage: (key: string, values: string[] | string = []) => String(JSON.parse(readFileSync('extension/_locales/pt_BR/messages.json', 'utf8'))[key]?.message ?? key).replace(/\$(\d)/g, (_, n) => [values].flat()[Number(n) - 1] ?? '') },
    storage: { session: store(session), local: store(local) },
    runtime: { onMessage: { addListener: (fn: typeof listener) => { listener = fn; } }, getManifest: () => ({ version: '0.4.0' }), reload: vi.fn(), getURL: (path: string) => `chrome-extension://test/${path}` },
    alarms: { create: vi.fn(async () => {}), onAlarm: { addListener: (fn: typeof alarm) => { alarm = fn; } } },
  };
  const handled: Array<{ command: Record<string, unknown>; refusal?: string }> = [];
  let finishFirefox: (() => void) | undefined;
  const AraraAgent = {
    busy: false, finish: vi.fn(), keepAlive: vi.fn(),
    handle: vi.fn(async (command: Record<string, unknown>, report: (id: string, result: unknown) => Promise<unknown>, refusal?: string) => {
      handled.push({ command, refusal });
      if (options.firefox || options.hold) await new Promise<void>(resolve => { finishFirefox = resolve; });
      await report(command.id as string, refusal ? { error: refusal } : { text: `done ${command.action}` });
    }),
  };
  const AraraUpdates = { freshness: async () => options.update ?? null };
  const browser = options.firefox ? { runtime: { getBrowserInfo: vi.fn() } } : undefined;
  const navigator = { userAgentData: { brands: (options.brands ?? ['Google Chrome', 'Chromium']).map(brand => ({ brand, version: '130' })) } };
  const isControlling = (id: number) => id === 7 && options.controlling === true;
  const AraraTabs = { isControlling, canReveal: (id: number, reveal: string) => isControlling(id) && reveal === 'current', setCursor: vi.fn() };
  runInNewContext(source, { chrome, browser, navigator, fetch: request, crypto: webcrypto, AbortSignal, AraraUpdates, AraraAgent, AraraTabs, setTimeout, clearTimeout, setInterval: () => 0, URL, Response });
  const popup = (message: unknown) => new Promise<any>(resolve => listener(message, {}, resolve));
  const fromTab = (message: unknown, frameId = 0, tabId = 7) => new Promise<any>(resolve => listener(message, { tab: { id: tabId }, frameId, url: 'https://example.com/' }, resolve));
  return { chrome, request, session, local, results, polls, handled, AraraAgent, popup, fromTab, alarm: (name: string) => alarm({ name }), finishFirefox: () => finishFirefox?.() };
}

describe('automatic connection to Arara Code', () => {
  it('runs background delays only for a tab under control', async () => {
    const inactive = await fixture();
    const active = await fixture({ controlling: true });
    expect(await inactive.fromTab({ type: 'agentDelay', ms: 1 })).toEqual({ ok: false });
    expect(await active.popup({ type: 'agentDelay', ms: 1 })).toEqual({ ok: false });
    expect(await active.fromTab({ type: 'agentDelay', ms: 1 })).toEqual({ ok: true });
  });

  it('forwards only the current notice from the controlled top-level tab', async () => {
    const f = await fixture({ controlling: true });
    await vi.waitFor(() => expect(f.session.get('connectionStatus')).toMatchObject({ ok: true }));
    const message = { type: 'agentReveal', id: 'current' };
    expect(await f.popup(message)).toEqual({ ok: false });
    expect(await f.fromTab(message, 1)).toEqual({ ok: false });
    expect(await f.fromTab(message, 0, 8)).toEqual({ ok: false });
    expect(await f.fromTab({ ...message, id: 'old' })).toEqual({ ok: false });
    expect(await f.fromTab(message)).toEqual({ ok: true });
    const requests = f.request.mock.calls.filter(([url]) => String(url).endsWith('/browser/reveal'));
    expect(requests).toHaveLength(1);
    expect(JSON.parse(String(requests[0][1]?.body))).toEqual({ worker: 'worker-1', id: 'current' });
  });

  it('finds the hub without a code, checks that the port is really Arara Code and keeps polling', async () => {
    const f = await fixture({ hubs: [{ port: 47317, hello: { app: 'other-app' } }, { port: 47318 }, { port: 47319, hello: HELLO }] });
    await vi.waitFor(() => expect(f.session.get('connectionStatus')).toMatchObject({ ok: true, ides: 1 }));
    expect(f.polls[0]).toMatchObject({ port: 47319, body: { worker: 'worker-1', name: 'Chrome', version: '0.4.0', wait: 8000 } });
    const started = Date.now();
    await vi.waitFor(() => expect(f.polls.length).toBeGreaterThan(2), { timeout: 5000 });
    expect(Date.now() - started, 'a hub that answers at once is not polled in a busy loop').toBeGreaterThanOrEqual(900);
    expect(f.local.has('connection')).toBe(false);
    expect(f.request.mock.calls.some(([url]) => String(url).includes(':47317/browser/'))).toBe(false);
  });

  it('stays searching while no Arara Code is open and connects as soon as one appears', async () => {
    const hubs: Hub[] = [];
    const f = await fixture({ hubs });
    await vi.waitFor(() => expect(f.session.get('connectionStatus')).toMatchObject({ ok: false }));
    hubs.push({ port: 47320, hello: HELLO });
    await vi.waitFor(() => expect(f.session.get('connectionStatus')).toMatchObject({ ok: true }), { timeout: 5000 });
  });

  it('moves to the next Arara Code when the hosting window closes', async () => {
    const hubs: Hub[] = [{ port: 47317, hello: HELLO }];
    const f = await fixture({ hubs });
    await vi.waitFor(() => expect(f.polls.length).toBeGreaterThan(0));
    hubs[0].fail = true;
    hubs.push({ port: 47318, hello: HELLO });
    await vi.waitFor(() => expect(f.polls.some(poll => poll.port === 47318)).toBe(true), { timeout: 5000 });
    expect(f.session.get('connectionStatus')).toMatchObject({ ok: true });
  });

  it('finishes focus for the named clients without dispatching another page action', async () => {
    const f = await fixture({ hubs: [{ port: 47317, hello: HELLO, polls: [{ active: ['c', 5], finished: ['a', null, 'b'], commands: [] }] }] });
    await vi.waitFor(() => expect(f.AraraAgent.finish.mock.calls).toEqual([['a'], ['b']]));
    expect(f.AraraAgent.keepAlive.mock.calls).toEqual([['c']]);
    expect(f.handled).toEqual([]);
  });
  it('runs commands of several conversations at once and reports each result to the hub', async () => {
    const f = await fixture({ hubs: [{ port: 47317, hello: HELLO, polls: [{ commands: [{ id: 'a', client: 'claude:1', action: 'click', args: {} }, { id: 'b', client: 'codex:2', action: 'read', args: {} }], ides: 3 }], ides: 3 }] });
    await vi.waitFor(() => expect(f.results.map(result => result.body.id).sort()).toEqual(['a', 'b']));
    expect(f.handled.map(item => item.command.client)).toEqual(['claude:1', 'codex:2']);
    expect(f.results[0].body).toMatchObject({ worker: 'worker-1', result: { text: expect.stringMatching(/^done /) } });
    await vi.waitFor(() => expect(f.session.get('connectionStatus')).toMatchObject({ ok: true, ides: 3 }));
  });

  it('tells the hub which commands are running so a lost delivery is resent but a running one never is', async () => {
    const command = { id: 'r1', client: 'c', action: 'click', args: {} };
    const f = await fixture({ hold: true, hubs: [{ port: 47317, hello: HELLO, polls: [{ commands: [command], ides: 1 }, { commands: [command], ides: 1 }] }] });
    await vi.waitFor(() => expect(f.polls.length).toBeGreaterThan(2), { timeout: 5000 });
    expect(f.AraraAgent.handle).toHaveBeenCalledTimes(1);
    expect(f.polls[1].body.running).toEqual(['r1']);
    expect(f.session.get('inFlight')).toEqual(['r1']);
    f.finishFirefox();
    await vi.waitFor(() => expect(f.results.map(result => result.body.id)).toEqual(['r1']), { timeout: 5000 });
    await vi.waitFor(() => expect(f.polls.at(-1)!.body.running).toEqual([]), { timeout: 5000 });
    expect(f.session.get('inFlight')).toEqual([]);
  });

  it('reports actions cut by a browser restart as interrupted instead of running them again', async () => {
    const f = await fixture({ inFlight: ['lost-1'] });
    await vi.waitFor(() => expect(f.results).toHaveLength(1));
    expect(f.results[0].body).toMatchObject({ id: 'lost-1', result: { error: expect.stringContaining('reiniciou'), uncertain: true } });
    expect(f.AraraAgent.handle).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(f.session.get('inFlight')).toEqual([]));
  });

  it('sends a connection session that survives a worker restart and changes when the session storage is lost', async () => {
    const f = await fixture();
    await vi.waitFor(() => expect(f.polls.length).toBeGreaterThan(1), { timeout: 5000 });
    const session = f.polls[0].body.session as string;
    expect(session).toMatch(/^[0-9a-f-]{36}$/);
    expect(f.polls.every(poll => poll.body.session === session)).toBe(true);
    expect(f.session.get('connectionSession')).toBe(session);
    const restarted = await fixture({ connectionSession: session });
    await vi.waitFor(() => expect(restarted.polls.length).toBeGreaterThan(0));
    expect(restarted.polls[0].body.session).toBe(session);
    const reloaded = await fixture();
    await vi.waitFor(() => expect(reloaded.polls.length).toBeGreaterThan(0));
    expect(reloaded.polls[0].body.session).not.toBe(session);
  });

  it('refuses work while a newer release exists and tells the hub the version', async () => {
    const f = await fixture({ update: { version: '0.5.0', url: 'https://github.com/arara-ide/arara-browser/releases/download/v0.5.0/arara-browser-0.5.0.zip' }, hubs: [{ port: 47317, hello: HELLO, polls: [{ commands: [{ id: 'x', action: 'click', args: {} }], ides: 1 }] }] });
    await vi.waitFor(() => expect(f.results).toHaveLength(1));
    expect(f.polls[0].body).toMatchObject({ version: '0.4.0', outdated: { latest: '0.5.0' } });
    expect((f.results[0].body.result as { error: string }).error).toContain('0.5.0');
    expect(f.session.get('outdated')).toMatchObject({ current: '0.4.0', latest: '0.5.0' });
  });

  it('reloads itself when Arara Code replaced the files and no action is running', async () => {
    const f = await fixture({ hubs: [{ port: 47317, hello: HELLO, polls: [{ commands: [], ides: 1, reload: true }] }] });
    await vi.waitFor(() => expect(f.chrome.runtime.reload).toHaveBeenCalled());
  });

  it('keeps Firefox actions inside a browser event until they finish', async () => {
    const f = await fixture({ firefox: true, hubs: [{ port: 47317, hello: HELLO, polls: [{ commands: [{ id: 'f1', action: 'read', args: {} }], ides: 1 }] }] });
    await vi.waitFor(() => expect(f.chrome.alarms.create).toHaveBeenCalledWith('agent', { when: expect.any(Number) }));
    expect(f.polls[0].body).toMatchObject({ name: 'Firefox' });
    expect(f.AraraAgent.handle).not.toHaveBeenCalled();
    let ended = false;
    const work = f.alarm('agent').then(() => { ended = true; });
    await vi.waitFor(() => expect(f.AraraAgent.handle).toHaveBeenCalledTimes(1));
    expect(ended).toBe(false);
    f.finishFirefox();
    await work;
    expect(ended).toBe(true);
    expect(f.results.map(result => result.body.id)).toEqual(['f1']);
  });

  it('names Edge and Brave, answers the popup and ignores pages', async () => {
    const edge = await fixture({ brands: ['Microsoft Edge', 'Chromium'] });
    await vi.waitFor(() => expect(edge.polls[0]?.body.name).toBe('Edge'));
    const brave = await fixture({ brands: ['Brave', 'Chromium'] });
    await vi.waitFor(() => expect(brave.polls[0]?.body.name).toBe('Brave'));
    expect(await brave.popup({ type: 'releaseCheck' })).toEqual({ update: null, failed: false });
    expect(await brave.popup({ type: 'wake' })).toMatchObject({ ok: true });
    expect(await brave.fromTab({ type: 'releaseCheck' })).toEqual({ ok: false });
    expect(await brave.fromTab({ type: 'connect', connection: { port: 1, token: 'x' } })).toEqual({ ok: false });
  });
});
