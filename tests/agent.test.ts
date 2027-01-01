import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('page agent field descriptions', () => {
  it('omits passwords even when a field has no accessible label', () => {
    const scope = { chrome: { runtime: { id: 'test' } }, document: {} };
    runInNewContext(readFileSync('extension/agent-dom.js', 'utf8'), scope);
    const { describe: describeElement } = (scope as typeof scope & { AraraDom: { describe(element: unknown): string } }).AraraDom;
    const field = { tagName: 'INPUT', value: 'fixture-value', getAttribute: () => null };
    expect(describeElement({ ...field, type: 'password' })).toMatch(/^uid=u\d+ input\[password\] ""$/);
    expect(describeElement({ ...field, type: 'text' })).toContain('value="fixture-value"');
  });
});

function fixture(extraTabs: Array<{ id: number; windowId: number; active: boolean; status: string; url: string; title: string; discarded?: boolean }> = []) {
  const tabs = [
    { id: 1, windowId: 9, active: true, status: 'complete', url: 'https://example.com/', title: 'Example' },
    { id: 2, windowId: 9, active: false, status: 'complete', url: 'https://other.test/', title: 'Other' },
    { id: 3, windowId: 9, active: false, status: 'complete', url: 'chrome://settings/', title: 'Settings' },
    ...extraTabs,
  ];
  let nextTab = Math.max(...tabs.map(tab => tab.id)) + 1, nextWindow = 10;
  const session = new Map<string, unknown>();
  const create = (url: string, windowId: number, active: boolean) => {
    const tab = { id: nextTab++, windowId, active, status: 'complete', url, title: tabs.find(tab => tab.url === url)?.title ?? 'New' };
    tabs.push(tab);
    return tab;
  };
  const sendMessage = vi.fn(async (_id: number, message: { type: string }) => message.type === 'agentRun' ? { text: 'clicked' } : undefined);
  const updates = new Set<(...args: any[]) => void>();
  const activations = new Set<(change: { windowId: number; tabId: number }) => void>();
  const activate = (id: number) => {
    const tab = tabs.find(item => item.id === id)!;
    for (const peer of tabs) if (peer.windowId === tab.windowId) peer.active = peer.id === id;
    for (const listener of activations) listener({ windowId: tab.windowId, tabId: id });
  };
  const chrome = {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
    tabs: {
      query: vi.fn(async (filter: { active?: boolean; windowId?: number }) => tabs.filter(tab => (filter.active === undefined || tab.active === filter.active) && (filter.windowId === undefined || tab.windowId === filter.windowId))),
      get: vi.fn(async (id: number) => { const tab = tabs.find(t => t.id === id); if (!tab) throw new Error('gone'); return { ...tab, index: tabs.filter(peer => peer.windowId === tab.windowId).indexOf(tab) }; }),
      update: vi.fn(async (id: number, change: { url?: string; active?: boolean }) => {
        const tab = Object.assign(tabs.find(t => t.id === id)!, change);
        if (change.active) activate(id);
        if (change.url) for (const update of updates) update(id, { status: 'complete' }, tab);
        return tab;
      }),
      move: vi.fn(async (id: number, change: { windowId: number }) => Object.assign(tabs.find(tab => tab.id === id)!, { windowId: change.windowId })),
      create: vi.fn(async ({ url, active }: { url: string; active: boolean }) => create(url, 9, active)),
      remove: vi.fn(async () => {}), goBack: vi.fn(async () => {}), goForward: vi.fn(async () => {}), reload: vi.fn(async () => {}),
      captureVisibleTab: vi.fn(async () => 'data:image/png;base64,AAAA'), sendMessage,
      onUpdated: { addListener: vi.fn(fn => updates.add(fn)), removeListener: vi.fn(fn => updates.delete(fn)) }, onRemoved: { addListener: vi.fn() }, onActivated: { addListener: vi.fn(fn => activations.add(fn)), removeListener: vi.fn(fn => activations.delete(fn)) },
    },
    windows: {
      create: vi.fn(async ({ tabId, url }: { tabId?: number; url?: string; focused: boolean; incognito: boolean }) => {
        const id = nextWindow++;
        const tab = tabId === undefined ? create(url!, id, true) : Object.assign(tabs.find(tab => tab.id === tabId)!, { windowId: id, active: true });
        return { id, tabs: [tab] };
      }),
      update: vi.fn(async () => {}),
    },
    cookies: { getAll: vi.fn(async (_details: { url?: string; domain?: string }) => [] as Array<Record<string, unknown>>) },
    storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) }, session: {
      get: vi.fn(async (key: string | null) => key === null ? Object.fromEntries(session) : { [key]: session.get(key) }),
      set: vi.fn(async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) session.set(key, value); }),
      remove: vi.fn(async (key: string) => { session.delete(key); }),
    } },
    scripting: { executeScript: vi.fn(async (request: { world?: string; target?: { tabId: number }; func?: () => unknown }) => [{ result: request.world === 'MAIN' ? { value: '42' } : { text: 'clicked' } }]) },
  };
  const fetch = vi.fn(async () => ({ text: async () => readFileSync('extension/arara.svg', 'utf8') }));
  const load = (firefox = false) => {
    const scope: Record<string, unknown> = { chrome, URL, fetch, performance, setTimeout, clearTimeout };
    if (firefox) scope.browser = { runtime: { getBrowserInfo: vi.fn() } };
    scope.globalThis = scope;
    for (const file of ['agent-focus.js', 'agent-tabs.js', 'agent-worker.js']) runInNewContext(readFileSync(`extension/${file}`, 'utf8'), scope);
    return scope.AraraAgent as { execute(c: unknown): Promise<any>; finish(client: string): Promise<void>; keepAlive(client: string): void; handle(command: unknown, report: (id: string, result: unknown) => Promise<unknown>, refusal?: string): Promise<void>; busy: boolean; HANDLERS: Record<string, unknown> };
  };
  return { updates, agent: load(), restart: load, chrome, sendMessage, activate, tabs };
}

describe('web tab viewport', () => {
  it('lists only regular web tabs and keeps personal tabs protected', async () => {
    const f = fixture();
    f.tabs[0].title = 'Title — pageId=999';
    const list = async () => JSON.parse((await f.agent.execute({ action: 'list_pages', args: { format: 'tabs' } })).text);
    expect(await list()).toEqual([
      { id: 1, title: f.tabs[0].title, url: f.tabs[0].url, active: true, closable: false },
      { id: 2, title: 'Other', url: f.tabs[1].url, active: false, closable: false },
    ]);
    const open = await f.agent.execute({ action: 'view_page', args: { op: 'open', url: 'https://test.example/' } });
    expect(JSON.parse(open.text)).toEqual({ id: 4 });
    expect((await list())[2]).toMatchObject({ id: 4, closable: true });
    const close = (pageId: number) => f.agent.execute({ action: 'view_page', args: { op: 'close', pageId } });
    expect(await close(1)).toHaveProperty('error');
    expect(f.chrome.tabs.remove).not.toHaveBeenCalled();
    await close(4);
    expect(f.chrome.tabs.remove).toHaveBeenCalledWith(4);
  });
  it('never falls back to a different tab or accesses private or non-web pages', async () => {
    const f = fixture();
    Object.assign(f.tabs[1], { incognito: true });
    for (const pageId of [undefined, 2, 3, 999]) {
      expect(await f.agent.execute({ action: 'view_page', args: { op: 'frame', pageId } })).toHaveProperty('error');
    }
    for (const url of ['file:///test', 'https://user:secret@test.example/', 'javascript:void(0)']) {
      expect(await f.agent.execute({ action: 'view_page', args: { op: 'open', url } })).toHaveProperty('error');
    }
    expect(f.chrome.tabs.captureVisibleTab).not.toHaveBeenCalled();
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });
  it('never reactivates an inactive tab for a delayed interaction after focus was released', async () => {
    const f = fixture();
    const view = (op: string) => f.agent.execute({ client: 'phone', action: 'view_page', args: { op, pageId: 2, frame: 'stale', x: 0.5, y: 0.4, url: 'https://example.org/' } });
    await view('frame');
    await f.agent.finish('phone');
    expect(f.tabs[0].active).toBe(true);
    f.chrome.tabs.update.mockClear();
    f.chrome.scripting.executeScript.mockClear();
    for (const op of ['tap', 'scroll', 'fill', 'key', 'navigate', 'back', 'forward', 'reload', 'watch']) {
      expect(await view(op)).toHaveProperty('error');
    }
    expect(f.chrome.tabs.update).not.toHaveBeenCalled();
    expect(f.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(f.tabs[0].active).toBe(true);
  });
  it('walks the page history on the phone and reports when there is no page in that direction', async () => {
    const f = fixture();
    const go = (op: string) => f.agent.execute({ client: 'phone', action: 'view_page', args: { op, pageId: 1, frame: 'one' } });
    const directions: unknown[] = [];
    let moves = true;
    f.chrome.scripting.executeScript.mockImplementation(async (request: { args?: unknown[] }) => {
      const direction = request.args?.[0];
      if (direction !== 'back' && direction !== 'forward') return [{ result: { text: '' } }] as never;
      directions.push(direction);
      if (moves) await f.chrome.tabs.update(1, { url: 'https://example.com/' + direction });
      return [];
    });
    vi.useFakeTimers();
    try {
      expect(await go('back')).not.toHaveProperty('error');
      expect(await go('forward')).not.toHaveProperty('error');
      moves = false;
      const pending = go('back');
      await vi.advanceTimersByTimeAsync(2000);
      expect(await pending).toHaveProperty('error');
      expect(directions).toEqual(['back', 'forward', 'back']);
      expect(f.chrome.tabs.goBack).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('captures the chosen tab as JPEG and stops watching when the user switches tabs', async () => {
    const f = fixture();
    f.chrome.tabs.captureVisibleTab.mockResolvedValue('data:image/jpeg;base64,AAAA');
    f.chrome.scripting.executeScript.mockResolvedValue([{ result: { text: { frame: 'one' } } }]);
    const view = (op: string) => f.agent.execute({ client: 'phone', action: 'view_page', args: { op, pageId: 2 } });
    const result = await view('frame');
    expect(result.images).toEqual([{ mimeType: 'image/jpeg', data: 'AAAA' }]);
    expect(JSON.parse(result.text)).toMatchObject({ id: 2, url: 'https://other.test/', frame: 'one' });
    f.activate(1);
    expect(await view('watch')).toHaveProperty('error');
    expect(f.chrome.tabs.captureVisibleTab).toHaveBeenCalledOnce();
    expect(f.tabs[0].active).toBe(true);
    await f.agent.finish('phone');
  });
});

describe('focus in the current window', () => {
  const extra = (id: number, windowId = 9, active = false) => ({ id, windowId, active, status: 'complete', url: 'https://extra.test/' + id, title: 'Extra' });
  const select = (f: ReturnType<typeof fixture>, client: string, pageId: number) => f.agent.execute({ action: 'select_page', client, args: { pageId } });
  const active = (f: ReturnType<typeof fixture>, windowId = 9) => f.tabs.find(tab => tab.windowId === windowId && tab.active)?.id;

  it('keeps the original tab and the queue usable after the browser refuses to activate a tab', async () => {
    const f = fixture([extra(4)]);
    await select(f, 'a', 2);
    await select(f, 'b', 4);
    f.chrome.tabs.update.mockRejectedValueOnce(new Error('activation refused'));
    expect(await f.agent.execute({ client: 'a', action: 'type_text' })).toEqual({ error: 'activation refused' });
    expect(f.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(await f.agent.execute({ client: 'b', action: 'fill' })).toEqual({ text: 'clicked' });
    expect(active(f)).toBe(4);
    await f.agent.finish('a');
    await f.agent.finish('b');
    expect(active(f)).toBe(1);
  });

  it('opens an explicit foreground page in the work window without changing the personal window', async () => {
    const f = fixture();
    const opened = await f.agent.execute({ client: 'a', action: 'new_page', separateWindow: true, args: { background: false, url: 'https://new.test/' } });
    expect(opened.text).toContain('* pageId=4');
    expect(f.chrome.tabs.create).toHaveBeenCalledWith(expect.objectContaining({ active: false }));
    expect(active(f)).toBe(1);
    expect(active(f, 10)).toBe(4);
    expect(f.chrome.windows.create).toHaveBeenCalledWith(expect.objectContaining({ tabId: 4, focused: false }));
  });

  it('queues entire actions in order, including the first failure, without blocking another window', async () => {
    const f = fixture([extra(4), extra(5, 12, true)]);
    await Promise.all([select(f, 'a', 2), select(f, 'b', 4), select(f, 'c', 5)]);
    const started: number[] = [];
    const release = Promise.withResolvers<void>();
    const first = Promise.withResolvers<void>();
    f.chrome.scripting.executeScript.mockImplementation(async request => {
      const id = request.target!.tabId!;
      started.push(id);
      if (id === 2) {
        first.resolve();
        await release.promise;
        throw new Error('input failed');
      }
      return [{ result: { text: 'done' } }];
    });
    const run = (client: string) => f.agent.execute({ client, action: 'type_text', args: { text: client } });
    const a = run('a');
    await first.promise;
    const b = run('b');
    expect(await run('c')).toEqual({ text: 'done' });
    expect(started).toEqual([2, 5]);
    expect(active(f)).toBe(2);
    expect(active(f, 12)).toBe(5);
    release.resolve();
    expect(await a).toEqual({ error: 'input failed' });
    expect(await b).toEqual({ text: 'done' });
    expect(started).toEqual([2, 5, 4]);
    expect(active(f)).toBe(4);
    expect(f.chrome.windows.create).not.toHaveBeenCalled();
    expect(f.chrome.tabs.move).not.toHaveBeenCalled();
    await f.agent.finish('a');
    expect(active(f)).toBe(4);
    await f.agent.finish('b');
    expect(active(f)).toBe(1);
    expect(active(f, 12)).toBe(5);
    expect(f.chrome.windows.update).not.toHaveBeenCalled();
  });

  it('keeps a capture exclusive and discards it on manual activation', async () => {
    const f = fixture([extra(4)]);
    await select(f, 'a', 2);
    await select(f, 'b', 4);
    const start = Promise.withResolvers<void>(), end = Promise.withResolvers<string>();
    f.chrome.tabs.captureVisibleTab.mockImplementation(async () => { start.resolve(); return end.promise; });
    const capture = f.agent.execute({ client: 'a', action: 'take_screenshot' });
    await start.promise;
    const fill = f.agent.execute({ client: 'b', action: 'fill' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.chrome.scripting.executeScript).not.toHaveBeenCalled();
    f.activate(3);
    end.resolve('data:image/png;base64,AAAA');
    expect((await capture).error).toMatch(/active tab changed/);
    await fill;
    await f.agent.finish('a');
    await f.agent.finish('b');
    expect(active(f)).toBe(3);
  });

  it.each(['switch', 'switch back', 'close', 'move'])('does not restore after a user change (%s)', async change => {
    const f = fixture();
    await select(f, 'a', 2);
    await f.agent.execute({ client: 'a', action: 'type_text', args: { separateWindow: true } });
    expect(active(f)).toBe(2);
    if (change === 'close') f.tabs.splice(0, 1);
    if (change === 'move') f.tabs[0].windowId = 12;
    if (change.startsWith('switch')) f.activate(3);
    if (change === 'switch back') f.activate(2);
    await f.agent.finish('a');
    expect(f.chrome.tabs.update).toHaveBeenCalledExactlyOnceWith(2, { active: true });
    expect(active(f)).toBe(change === 'switch' ? 3 : 2);
  });

  it('rejects a capture even if the user switches back before the image arrives', async () => {
    const f = fixture();
    await select(f, 'a', 2);
    f.chrome.tabs.captureVisibleTab.mockImplementationOnce(async () => {
      f.activate(3);
      f.activate(2);
      return 'data:image/png;base64,AAAA';
    });
    const result = await f.agent.execute({ client: 'a', action: 'take_screenshot' });
    expect(result.error).toMatch(/active tab changed/);
    expect(result.images).toBeUndefined();
    await f.agent.finish('a');
    expect(active(f)).toBe(2);
  });

  it('gives the original tab back before moving the active work tab out of its window', async () => {
    const f = fixture();
    await select(f, 'a', 2);
    await f.agent.execute({ client: 'a', action: 'fill' });
    expect(active(f)).toBe(2);
    const result = await f.agent.execute({ client: 'a', action: 'fill', separateWindow: true });
    expect(result.error).toBeUndefined();
    expect((await f.chrome.tabs.get(2)).windowId).not.toBe(9);
    expect(active(f)).toBe(1);
    await f.agent.finish('a');
    expect(active(f)).toBe(1);
  });

  it('remembers the end of a turn that is still queued for focus', async () => {
    const f = fixture([extra(4)]);
    await select(f, 'a', 2);
    await select(f, 'b', 4);
    const start = Promise.withResolvers<void>(), end = Promise.withResolvers<void>();
    f.chrome.scripting.executeScript.mockImplementationOnce(async () => {
      start.resolve();
      await end.promise;
      return [{ result: { text: 'done' } }];
    });
    const first = f.agent.execute({ client: 'a', action: 'fill' });
    await start.promise;
    const queued = f.agent.execute({ client: 'b', action: 'fill' });
    await new Promise(resolve => setTimeout(resolve, 0));
    const finished = f.agent.finish('b');
    end.resolve();
    await Promise.all([first, queued, finished]);
    await f.agent.finish('a');
    expect(active(f)).toBe(1);
  });

  it('brings only the selected work tab back when switching to the current window', async () => {
    const f = fixture([extra(4)]);
    await select(f, 'a', 2);
    await select(f, 'b', 4);
    await f.agent.execute({ client: 'a', action: 'read', separateWindow: true });
    await f.agent.execute({ client: 'b', action: 'read', separateWindow: true });
    expect((await f.chrome.tabs.get(2)).windowId).not.toBe(9);
    expect((await f.agent.execute({ client: 'a', action: 'fill' })).error).toBeUndefined();
    expect((await f.chrome.tabs.get(2)).windowId).toBe(9);
    expect((await f.chrome.tabs.get(4)).windowId).not.toBe(9);
    expect(active(f)).toBe(2);
    await f.agent.finish('a');
    expect(active(f)).toBe(1);
    expect(f.chrome.tabs.move).toHaveBeenCalledOnce();
  });

  it('returns to the user before closing a focused AI tab and waits for its last input', async () => {
    const f = fixture();
    const client = 'a';
    await f.agent.execute({ action: 'new_page', client, args: { url: 'https://new.test/', background: false } });
    const pageId = active(f);
    const started = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    f.chrome.scripting.executeScript.mockImplementationOnce(async () => {
      started.resolve();
      await done.promise;
      return [{ result: { text: 'ready' } }];
    });
    const input = f.agent.execute({ action: 'fill', client });
    await started.promise;
    const close = f.agent.execute({ action: 'close_page', client, args: { pageId } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.chrome.tabs.remove).not.toHaveBeenCalled();
    done.resolve();
    await Promise.all([input, close]);
    expect(f.chrome.tabs.remove).toHaveBeenCalledWith(pageId);
    expect(active(f)).toBe(1);
  });

  it('keeps waits and page inspection logs out of the typing queue', async () => {
    const f = fixture([extra(4)]);
    await select(f, 'a', 2);
    await select(f, 'b', 4);
    const start = Promise.withResolvers<void>(), end = Promise.withResolvers<void>();
    f.chrome.scripting.executeScript.mockImplementationOnce(async () => {
      start.resolve();
      await end.promise;
      return [{ result: { text: 'ready' } }];
    });
    const waiting = f.agent.execute({ client: 'a', action: 'wait_for' });
    await start.promise;
    expect(active(f)).toBe(1);
    expect((await f.agent.execute({ client: 'b', action: 'fill' })).text).toBe('clicked');
    await f.agent.execute({ client: 'a', action: 'list_console_messages' });
    expect(active(f)).toBe(4);
    end.resolve();
    expect((await waiting).text).toBe('ready');
    await f.agent.finish('b');
    expect(active(f)).toBe(1);
  });

  it('keeps focus through long turns and expires each missing client independently', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture([extra(4)]);
      await select(f, 'a', 2);
      await select(f, 'b', 4);
      await f.agent.handle({ id: 'first', client: 'a', action: 'fill' }, async () => {});
      await f.agent.handle({ id: 'next', client: 'b', action: 'fill' }, async () => {});
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(8000);
        f.agent.keepAlive('b');
        expect(active(f)).toBe(4);
      }
      await f.agent.finish('b');
      expect(active(f)).toBe(1);
      await f.agent.handle({ id: 'last', client: 'a', action: 'fill' }, async () => {});
      await vi.advanceTimersByTimeAsync(8000);
      f.agent.keepAlive('a');
      await vi.advanceTimersByTimeAsync(14999);
      expect(active(f)).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(active(f)).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('restores explicit foreground creation and keeps other windows independent on inactivity', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture([extra(4, 12, true), extra(5, 12)]);
      await f.agent.handle({ id: 'one', client: 'a', action: 'new_page', args: { background: false } }, async () => {});
      expect(active(f)).toBe(6);
      await vi.advanceTimersByTimeAsync(10000);
      await select(f, 'b', 5);
      await f.agent.handle({ id: 'two', client: 'b', action: 'fill' }, async () => {});
      await vi.advanceTimersByTimeAsync(5000);
      expect(active(f)).toBe(1);
      expect(active(f, 12)).toBe(5);
      await vi.advanceTimersByTimeAsync(10000);
      expect(active(f, 12)).toBe(4);
    } finally { vi.useRealTimers(); }
  });
});

describe('agent in the user browser', () => {
  it('serializes simultaneous Firefox work window creation and retains each selection after restart', async () => {
    const f = fixture();
    const agent = f.restart(true);
    const clients = ['first', 'second'];
    await Promise.all(clients.map((client, index) => agent.execute({ client, action: 'select_page', args: { pageId: index + 1 } })));
    const results = await Promise.all(clients.map(client => agent.execute({ client, separateWindow: true, action: 'read' })));
    expect(results).toEqual([{ text: 'clicked' }, { text: 'clicked' }]);
    expect(f.chrome.windows.create).toHaveBeenCalledOnce();
    expect(f.chrome.tabs.move).toHaveBeenCalledOnce();
    expect((await f.chrome.tabs.get(1)).windowId).toBe((await f.chrome.tabs.get(2)).windowId);
    const restarted = f.restart(true);
    for (const [index, client] of clients.entries()) {
      expect((await restarted.execute({ client, action: 'list_pages' })).text).toContain('* pageId=' + (index + 1));
    }
  });
  it('returns the tab at its original index after inactivity without focusing its window', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      await f.agent.execute({ action: 'select_page', args: { pageId: 2 } });
      await f.agent.handle({ id: 'read', separateWindow: true, action: 'read' }, async () => {});
      expect((await f.chrome.tabs.get(2)).windowId).not.toBe(9);
      await vi.advanceTimersByTimeAsync(15000);
      expect(f.chrome.tabs.move).toHaveBeenCalledWith(2, { windowId: 9, index: 1 });
      expect(f.chrome.windows.update).not.toHaveBeenCalled();
      expect(f.chrome.tabs.update).toHaveBeenCalledWith(1, { active: true });
    } finally {
      vi.useRealTimers();
    }
  });
  it('stops on missing navigation without repeating the link click', async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.chrome.scripting.executeScript.mockResolvedValueOnce([{ result: { text: { navigation: true } } }]);
      const pending = f.agent.execute({ action: 'click', args: { selector: 'a' } });
      await vi.advanceTimersByTimeAsync(31000);
      expect(await pending).toEqual({ error: expect.stringContaining('Navigation timed out') });
      expect(f.chrome.scripting.executeScript).toHaveBeenCalledOnce();
      expect(f.updates.size).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('ignores the previous complete document and other tabs until the navigation finishes', async () => {
    const f = fixture();
    const url = 'https://example.com/next';
    f.chrome.tabs.update.mockImplementationOnce(async id => {
      const old = await f.chrome.tabs.get(id);
      setTimeout(() => {
        for (const update of f.updates) {
          update(id, { title: 'Old' }, old);
          update(2, { status: 'complete' }, { ...old, url: 'https://other.test/' });
          update(id, { status: 'loading' }, { ...old, status: 'loading' });
          update(id, { status: 'complete' }, { ...old, url });
        }
      }, 5);
      return old;
    });
    expect((await f.agent.execute({ action: 'navigate_page', args: { url } })).text).toContain(url);
    expect(f.updates.size).toBe(0);
  });
  it('moves a personal tab by ID and sends the cursor only to that tab', async () => {
    const f = fixture();
    expect(await f.agent.execute({ separateWindow: true, action: 'click', args: { uid: 'u1' } })).toEqual({ text: 'clicked' });
    expect(f.chrome.scripting.executeScript).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 1, frameIds: [0] }, world: 'ISOLATED', args: ['click', { uid: 'u1' }] }));
    expect(f.chrome.windows.create).toHaveBeenCalledWith({ focused: false, incognito: false, tabId: 1 });
    expect(await f.chrome.tabs.get(1)).toMatchObject({ windowId: 10, active: true });
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.tabs.remove).not.toHaveBeenCalled();
    expect(f.chrome.tabs.reload).not.toHaveBeenCalled();
    expect(f.sendMessage.mock.calls).toEqual([[1, { type: 'agentCursorState', state: { active: true, zoom: 1, logo: readFileSync('extension/arara.svg', 'utf8') } }]]);
  });
  it('executes page actions without depending on a content message reply', async () => {
    const f = fixture();
    f.sendMessage.mockRejectedValue(new Error('No response'));
    expect(await f.agent.execute({ action: 'take_snapshot' })).toEqual({ text: 'clicked' });
    expect(f.sendMessage.mock.calls.some(([, message]) => message.type === 'agentRun')).toBe(false);
  });
  it('injects a missing page runner before executing an action once', async () => {
    const f = fixture();
    f.chrome.scripting.executeScript.mockResolvedValueOnce([{ result: { missing: true } }])
      .mockResolvedValueOnce([{}]).mockResolvedValueOnce([{}]);
    expect(await f.agent.execute({ action: 'fill', args: { uid: 'u1', value: 'Name' } })).toEqual({ text: 'clicked' });
    expect(f.chrome.scripting.executeScript).toHaveBeenCalledTimes(4);
  });
  it('preserves Firefox per-frame injection errors', async () => {
    const f = fixture();
    f.chrome.scripting.executeScript.mockResolvedValueOnce([{ result: { missing: true } }])
      .mockResolvedValueOnce([{}]).mockResolvedValueOnce([{ error: new Error('agent.js failed to initialize') }]);
    expect(await f.agent.execute({ action: 'take_snapshot' })).toEqual({ error: 'agent.js failed to initialize' });
    expect(f.chrome.scripting.executeScript).toHaveBeenCalledTimes(3);
  });
  it('does not retry actions after a page execution error or a lost result', async () => {
    const f = fixture();
    f.chrome.scripting.executeScript.mockRejectedValueOnce(new Error('Document unloaded'));
    expect(await f.agent.execute({ action: 'click', args: { uid: 'u1' } })).toEqual({ error: 'Document unloaded' });
    expect(f.chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    f.chrome.scripting.executeScript.mockResolvedValueOnce([]);
    expect((await f.agent.execute({ action: 'click', args: { uid: 'u1' } })).error).toMatch(/did not return a result/);
    expect(f.chrome.scripting.executeScript).toHaveBeenCalledTimes(2);
  });
  it('manages tabs, screenshots, scripts and devices like the native browser', async () => {
    const f = fixture();
    expect((await f.agent.execute({ action: 'list_pages' })).text).toContain('pageId=2 Other');
    expect((await f.agent.execute({ separateWindow: true, action: 'navigate_page', args: { url: 'https://arara.dev/' } })).text).toContain('url: https://arara.dev/');
    expect((await f.agent.execute({ separateWindow: true, action: 'navigate_page', args: { url: 'file:///etc/passwd' } })).error).toMatch(/http/);
    expect((await f.agent.execute({ action: 'select_page', args: { pageId: 2 } })).text).toContain('* pageId=2');
    expect((await f.agent.execute({ separateWindow: true, action: 'take_screenshot' })).images).toEqual([{ data: 'AAAA', mimeType: 'image/png' }]);
    expect(await f.agent.execute({ separateWindow: true, action: 'evaluate_script', args: { function: '() => 42' } })).toEqual({ text: '42' });
    await f.agent.execute({ separateWindow: true, action: 'set_device', args: { device: 'mobile' } });
    expect(f.chrome.windows.update).toHaveBeenCalledWith(11, { width: 375, height: 667, state: 'normal' });
    expect((await f.agent.execute({ action: 'new_page', args: { url: 'https://new.test/' } })).text).toContain('* pageId=4');
    expect((await f.agent.execute({ action: 'nope' })).error).toMatch(/Unknown action/);
  });
  it('refuses tabs that do not accept extensions', async () => {
    const f = fixture();
    await f.agent.execute({ action: 'select_page', args: { pageId: 3 } });
    expect((await f.agent.execute({ action: 'read' })).error).toMatch(/does not allow extensions/);
  });
  it('moves a newly opened tab by ID on first interaction and reuses it after a worker restart', async () => {
    const f = fixture();
    await f.agent.execute({ action: 'new_page', args: { url: 'https://new.test/' } });
    expect(f.chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://new.test/', active: false });
    expect(f.chrome.windows.create).not.toHaveBeenCalled();
    expect(f.sendMessage).not.toHaveBeenCalled();
    await f.restart().execute({ separateWindow: true, action: 'take_snapshot' });
    expect(f.chrome.windows.create).toHaveBeenCalledExactlyOnceWith({ tabId: 4, focused: false, incognito: false });
    await f.restart().execute({ separateWindow: true, action: 'click', args: { uid: 'u1' } });
    expect(f.chrome.windows.create).toHaveBeenCalledOnce();
    expect(f.chrome.scripting.executeScript.mock.calls.map(([request]) => request.target?.tabId)).toEqual([4, 4]);
  });
  it('keeps selection passive and continues in the same tab when the browser refuses to move it', async () => {
    const f = fixture();
    await f.agent.execute({ action: 'select_page', args: { pageId: 2 } });
    expect(f.chrome.tabs.update).not.toHaveBeenCalled();
    expect(f.chrome.windows.update).not.toHaveBeenCalled();
    expect((await f.agent.execute({ action: 'close_page' })).error).toMatch(/tabs opened by the agent/);
    expect(f.chrome.tabs.remove).not.toHaveBeenCalled();
    f.chrome.windows.create.mockRejectedValueOnce(new Error('Window unavailable'));
    expect(await f.agent.execute({ separateWindow: true, action: 'click' })).toEqual({ text: 'clicked' });
    expect(await f.chrome.tabs.get(2)).toMatchObject({ windowId: 9 });
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.scripting.executeScript.mock.calls[0][0].target?.tabId).toBe(2);
  });
  it('keeps the last tab in its window and never gives the agent ownership of a moved personal tab', async () => {
    const f = fixture([{ id: 7, windowId: 12, active: true, status: 'complete', url: 'https://single.test/', title: 'Single' }]);
    await f.agent.execute({ action: 'select_page', args: { pageId: 7 } });
    expect(await f.agent.execute({ separateWindow: true, action: 'click' })).toEqual({ text: 'clicked' });
    expect(f.chrome.windows.create).not.toHaveBeenCalled();
    await f.agent.execute({ action: 'select_page', args: { pageId: 1 } });
    await f.agent.execute({ separateWindow: true, action: 'read' });
    expect(f.chrome.windows.create).toHaveBeenCalledWith(expect.objectContaining({ tabId: 1 }));
    expect((await f.agent.execute({ action: 'close_page' })).error).toMatch(/tabs opened by the agent/);
    expect(f.chrome.tabs.remove).not.toHaveBeenCalled();
  });
  it('reports each command result once and tracks running work', async () => {
    const f = fixture();
    const report = vi.fn(async (_id: string, _result: unknown) => ({}));
    const running = f.agent.handle({ id: 'c1', action: 'list_pages', args: {} }, report);
    expect(f.agent.busy).toBe(true);
    await running;
    expect(f.agent.busy).toBe(false);
    expect(report).toHaveBeenCalledOnce();
    expect(report.mock.calls[0]).toEqual(['c1', { text: expect.stringContaining('pageId=1') }]);
  });
  it('answers every command with the update request while the extension is outdated', async () => {
    const f = fixture();
    const report = vi.fn(async (_id: string, _result: unknown) => ({}));
    await f.agent.handle({ id: 'c1', action: 'click', args: { uid: 'u1' } }, report, 'Update Arara Browser');
    expect(report).toHaveBeenCalledWith('c1', { error: 'Update Arara Browser' });
    expect(f.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });
  it('keeps one selected tab per conversation so several chats work in parallel', async () => {
    const f = fixture();
    await f.agent.execute({ client: 'claude:a', action: 'select_page', args: { pageId: 2, bringToFront: false } });
    const [mine, theirs] = await Promise.all([
      f.agent.execute({ client: 'claude:a', action: 'click', args: { uid: 'u1' } }),
      f.agent.execute({ client: 'codex:b', action: 'click', args: { uid: 'u2' } }),
    ]);
    expect([mine, theirs]).toEqual([{ text: 'clicked' }, { text: 'clicked' }]);
    const targets = f.chrome.scripting.executeScript.mock.calls.map(([request]) => [request.target?.tabId, (request as { args?: unknown[] }).args?.[1]]);
    expect(targets).toContainEqual([expect.any(Number), { uid: 'u1' }]);
    expect(targets).toContainEqual([expect.any(Number), { uid: 'u2' }]);
    expect((await f.agent.execute({ client: 'claude:a', action: 'list_pages' })).text).toMatch(/^\* pageId=2 Other /m);
    expect((await f.agent.execute({ client: 'codex:b', action: 'list_pages' })).text).toMatch(/^\* pageId=1 Example /m);
    expect(new Set(f.sendMessage.mock.calls.map(([id]) => id))).toEqual(new Set([1, 2]));
  });
});

describe('export_session action', () => {
  it('registers export_session in HANDLERS and declares cookies permission in manifest', () => {
    const f = fixture();
    expect(typeof f.agent.HANDLERS.export_session).toBe('function');
    const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
    expect(manifest.permissions).toContain('cookies');
  });

  it('rejects non-http(s) and malformed urls without reading cookies or tabs', async () => {
    const f = fixture();
    for (const url of ['file:///etc/passwd', 'chrome://settings/', 'javascript:alert(1)', 'ftp://example.com/', '', 'https://', ' https://example.com', undefined, 42]) {
      expect(await f.agent.execute({ action: 'export_session', args: { url } })).toEqual({ error: 'export_session needs an http(s) url.' });
    }
    expect(f.chrome.cookies.getAll).not.toHaveBeenCalled();
    expect(f.chrome.tabs.query).not.toHaveBeenCalled();
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.tabs.update).not.toHaveBeenCalled();
  });

  it('unions and deduplicates cookies, maps only contract fields, and reads localStorage from an open same-origin tab', async () => {
    const f = fixture([{ id: 5, windowId: 9, active: false, status: 'complete', url: 'https://dash.cloudflare.com/other', title: 'Cloudflare' }]);
    const url = 'https://dash.cloudflare.com/accounts/123';
    f.chrome.cookies.getAll.mockImplementation(async (details: { url?: string; domain?: string }) => {
      if (details.url === url) {
        return [
          { name: 'cf_auth', value: 'secret-1', domain: '.cloudflare.com', path: '/', secure: true, httpOnly: true, sameSite: 'lax', hostOnly: false, session: false, expirationDate: 1900000000, storeId: '0', partitionKey: { topLevelSite: 'https://cloudflare.com' }, firstPartyDomain: 'cloudflare.com' },
          { name: 'sid', value: 'session-only', domain: 'dash.cloudflare.com', path: '/accounts', secure: true, httpOnly: true, sameSite: 'strict', hostOnly: true, session: true, storeId: '0' },
          { name: 'ab', value: '1', domain: 'c.cloudflare.com', path: '/', secure: true, httpOnly: false, sameSite: 'unspecified', hostOnly: true, session: false, expirationDate: 0, storeId: '0' },
        ];
      }
      if (details.domain === 'dash.cloudflare.com') {
        return [
          { name: 'cf_auth', value: 'duplicate-ignored', domain: '.cloudflare.com', path: '/', secure: true, httpOnly: true, sameSite: 'lax', hostOnly: false, session: false, expirationDate: 1900000999, storeId: '0' },
          { name: 'sid', value: 'root-path', domain: 'dash.cloudflare.com', path: '/', secure: true, httpOnly: true, sameSite: 'strict', hostOnly: true, session: true, storeId: '0' },
          { name: 'sub', value: 'sub-val', domain: 'api.dash.cloudflare.com', path: '/', secure: true, httpOnly: false, sameSite: 'no_restriction', hostOnly: false, session: false, expirationDate: 1900000100, storeId: '0' },
          { name: 'a', value: '2', domain: 'bc.cloudflare.com', path: '/', secure: true, httpOnly: false, sameSite: 'unspecified', hostOnly: true, session: true, storeId: '0' },
        ];
      }
      return [];
    });
    f.chrome.scripting.executeScript.mockImplementation(async (request: { target?: { tabId: number }; func?: () => unknown }) => {
      const value = runInNewContext(`(${request.func!.toString()})()`, { localStorage: { theme: 'dark', account: '123' } });
      return [{ result: value }];
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const reply = await f.agent.execute({ action: 'export_session', args: { url } });
    logSpy.mockRestore();
    expect(reply.error).toBeUndefined();
    const payload = JSON.parse(reply.text);
    expect(payload).toEqual({
      format: 'arara-session/1',
      url,
      origin: 'https://dash.cloudflare.com',
      cookies: [
        { name: 'cf_auth', value: 'secret-1', domain: '.cloudflare.com', path: '/', secure: true, httpOnly: true, sameSite: 'lax', hostOnly: false, session: false, expirationDate: 1900000000 },
        { name: 'sid', value: 'session-only', domain: 'dash.cloudflare.com', path: '/accounts', secure: true, httpOnly: true, sameSite: 'strict', hostOnly: true, session: true },
        { name: 'ab', value: '1', domain: 'c.cloudflare.com', path: '/', secure: true, httpOnly: false, sameSite: 'unspecified', hostOnly: true, session: false, expirationDate: 0 },
        { name: 'sid', value: 'root-path', domain: 'dash.cloudflare.com', path: '/', secure: true, httpOnly: true, sameSite: 'strict', hostOnly: true, session: true },
        { name: 'sub', value: 'sub-val', domain: 'api.dash.cloudflare.com', path: '/', secure: true, httpOnly: false, sameSite: 'no_restriction', hostOnly: false, session: false, expirationDate: 1900000100 },
        { name: 'a', value: '2', domain: 'bc.cloudflare.com', path: '/', secure: true, httpOnly: false, sameSite: 'unspecified', hostOnly: true, session: true },
      ],
      localStorage: { theme: 'dark', account: '123' },
    });
    expect('expirationDate' in payload.cookies[1]).toBe(false);
    expect(payload.cookies.every((cookie: Record<string, unknown>) => !('storeId' in cookie) && !('partitionKey' in cookie) && !('firstPartyDomain' in cookie))).toBe(true);
    expect(f.chrome.cookies.getAll).toHaveBeenCalledWith({ url });
    expect(f.chrome.cookies.getAll).toHaveBeenCalledWith({ domain: 'dash.cloudflare.com' });
    expect(f.chrome.scripting.executeScript).toHaveBeenCalledWith({ target: { tabId: 5 }, func: expect.any(Function) });
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.tabs.update).not.toHaveBeenCalled();
    expect(f.chrome.windows.update).not.toHaveBeenCalled();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.chrome.storage.local.set).not.toHaveBeenCalled();
    expect(f.chrome.storage.session.set).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('returns localStorage null without opening or focusing tabs when no matching tab is open', async () => {
    const f = fixture([{ id: 6, windowId: 9, active: false, status: 'complete', url: 'https://dash.cloudflare.com/', title: 'Discarded', discarded: true }]);
    const reply = await f.agent.execute({ action: 'export_session', args: { url: 'https://dash.cloudflare.com/' } });
    const payload = JSON.parse(reply.text);
    expect(payload).toEqual({
      format: 'arara-session/1',
      url: 'https://dash.cloudflare.com/',
      origin: 'https://dash.cloudflare.com',
      cookies: [],
      localStorage: null,
    });
    expect(f.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.tabs.update).not.toHaveBeenCalled();
    expect(f.chrome.windows.update).not.toHaveBeenCalled();
    expect(f.sendMessage).not.toHaveBeenCalled();
  });

  it('returns localStorage null when executeScript rejects, returns a frame error, or returns no result', async () => {
    const f = fixture();
    f.chrome.scripting.executeScript.mockRejectedValueOnce(new Error('Cannot access contents'));
    expect(JSON.parse((await f.agent.execute({ action: 'export_session', args: { url: 'https://example.com/' } })).text).localStorage).toBeNull();
    f.chrome.scripting.executeScript.mockResolvedValueOnce([{ error: new Error('SecurityError') }] as never);
    expect(JSON.parse((await f.agent.execute({ action: 'export_session', args: { url: 'https://example.com/' } })).text).localStorage).toBeNull();
    f.chrome.scripting.executeScript.mockResolvedValueOnce([]);
    expect(JSON.parse((await f.agent.execute({ action: 'export_session', args: { url: 'https://example.com/' } })).text).localStorage).toBeNull();
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.tabs.update).not.toHaveBeenCalled();
  });

  it('isolates chrome.cookies.getAll failures and throws only when both calls fail', async () => {
    const f = fixture();
    const url = 'https://example.com/app';
    f.chrome.cookies.getAll.mockImplementation(async (details: { url?: string; domain?: string }) => {
      if (details.url) throw new Error('First-party isolation requires firstPartyDomain');
      return [{ name: 'dom', value: 'v', domain: 'example.com', path: '/', secure: true, httpOnly: false, sameSite: 'lax', hostOnly: true, session: true, storeId: 'firefox-default' }];
    });
    f.chrome.scripting.executeScript.mockResolvedValueOnce([{ result: {} }] as never);
    const partialUrlFail = JSON.parse((await f.agent.execute({ action: 'export_session', args: { url } })).text);
    expect(partialUrlFail.cookies).toEqual([{ name: 'dom', value: 'v', domain: 'example.com', path: '/', secure: true, httpOnly: false, sameSite: 'lax', hostOnly: true, session: true }]);
    expect(partialUrlFail.localStorage).toEqual({});

    f.chrome.cookies.getAll.mockImplementation(async (details: { url?: string; domain?: string }) => {
      if (details.domain) throw new Error('First-party isolation requires firstPartyDomain');
      return [{ name: 'u', value: 'v2', domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'strict', hostOnly: false, session: true }];
    });
    f.chrome.scripting.executeScript.mockResolvedValueOnce([{ result: null }] as never);
    const partialDomainFail = JSON.parse((await f.agent.execute({ action: 'export_session', args: { url } })).text);
    expect(partialDomainFail.cookies).toEqual([{ name: 'u', value: 'v2', domain: '.example.com', path: '/', secure: true, httpOnly: true, sameSite: 'strict', hostOnly: false, session: true }]);
    expect(partialDomainFail.localStorage).toBeNull();

    f.chrome.cookies.getAll.mockRejectedValue(new Error('Cookies unavailable'));
    expect(await f.agent.execute({ action: 'export_session', args: { url } })).toEqual({ error: 'export_session could not read cookies.' });
  });

  it('executes export_session through the command handler', async () => {
    const f = fixture();
    f.chrome.cookies.getAll.mockResolvedValueOnce([{ name: 'token', value: 'abc', domain: 'example.com', path: '/', secure: true, httpOnly: true, sameSite: 'lax', hostOnly: true, session: true }]).mockResolvedValueOnce([]);
    f.chrome.scripting.executeScript.mockResolvedValueOnce([{ result: { k: 'v' } }] as never);
    const report = vi.fn(async (_id: string, _result: unknown) => ({}));
    await f.agent.handle({ id: 's1', action: 'export_session', args: { url: 'https://example.com/dashboard' } }, report);
    expect(report).toHaveBeenCalledOnce();
    const posted = { id: report.mock.calls[0][0], result: report.mock.calls[0][1] as { text: string } };
    expect(posted.id).toBe('s1');
    expect(JSON.parse(posted.result.text)).toEqual({
      format: 'arara-session/1',
      url: 'https://example.com/dashboard',
      origin: 'https://example.com',
      cookies: [{ name: 'token', value: 'abc', domain: 'example.com', path: '/', secure: true, httpOnly: true, sameSite: 'lax', hostOnly: true, session: true }],
      localStorage: { k: 'v' },
    });
    expect(f.chrome.tabs.create).not.toHaveBeenCalled();
    expect(f.chrome.tabs.update).not.toHaveBeenCalled();
    expect(f.sendMessage).not.toHaveBeenCalled();
  });
});
