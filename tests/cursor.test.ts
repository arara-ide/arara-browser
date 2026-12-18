import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

function load(file: string, scope: Record<string, unknown>) { scope.globalThis = scope; runInNewContext(readFileSync(`extension/${file}`, 'utf8'), scope); return scope; }
afterEach(() => { vi.useRealTimers(); });

describe('waiting for a control', () => {
  it('waits through absence, hidden state and aria-disabled before resolving', async () => {
    vi.useFakeTimers();
    const button = { matches: () => false, closest: vi.fn().mockReturnValue(true) };
    const shown = vi.fn().mockReturnValue(false);
    const querySelector = vi.fn().mockReturnValueOnce(null).mockReturnValue(button);
    const { AraraInput } = load('agent-input.js', { chrome: {}, setTimeout, document: { querySelector }, AraraDom: { shown } }) as any;
    const ready = vi.fn();
    const pending = AraraInput.waitFor({ selector: 'button', enabled: true }).then(ready);
    await vi.advanceTimersByTimeAsync(150);
    shown.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(ready).not.toHaveBeenCalled();
    button.closest.mockReturnValue(null);
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(ready).toHaveBeenCalledOnce();
  });
});

describe('AI cursor realism', () => {
  it('lands on a random point inside the visible part of the element', () => {
    const { AraraDom } = load('agent-dom.js', { innerWidth: 1000, innerHeight: 800 }) as any;
    const box = { left: 100, top: 50, width: 200, height: 40 };
    const view = { width: 1000, height: 800 };
    expect(AraraDom.pointIn(box, () => 0, view)).toEqual({ x: 112, y: 58 });
    expect(AraraDom.pointIn(box, () => 1, view)).toEqual({ x: 288, y: 82 });
    expect(AraraDom.pointIn(box, () => 0.5, view)).toEqual({ x: 200, y: 70 });
    expect(AraraDom.pointIn({ left: 900, top: 10, width: 300, height: 20 }, () => 1, view).x).toBeLessThanOrEqual(1000);
    expect(AraraDom.pointIn({ left: 100, top: 900, width: 50, height: 20 }, () => 0.5, view)).toBeNull();
  });
  it('types at 2000 characters per minute and draws a 22 px cursor', () => {
    const { AraraInput } = load('agent-input.js', { chrome: {} }) as any;
    expect(AraraInput.CHARS_PER_MINUTE).toBe(2000);
    expect(AraraInput.typingStep(10)).toBe(30);
    expect(AraraInput.typingStep(4000)).toBe(15);
    const { AraraCursor } = load('cursor.js', { document: { querySelectorAll: () => [] } }) as any;
    expect(AraraCursor.SIZE).toBe(22);
  });
  it('announces each activity transition once and skips the press animation in reduced motion', async () => {
    vi.useFakeTimers();
    const announcements: string[] = [];
    const classes = { add: vi.fn(), remove: vi.fn() };
    const roots = new Map<string, { innerHTML: string }>();
    const pointer = { style: {}, classList: classes };
    const badge = { style: {} };
    const button = { disabled: true, title: '', addEventListener: vi.fn() };
    const label = { textContent: '' };
    const live = { set textContent(text: string) { announcements.push(text); } };
    const createElement = (name: string) => ({
      isConnected: false, style: {},
      remove() { this.isConnected = false; },
      attachShadow() {
        const shadow = { innerHTML: '', getElementById: (id: string) => ({ p: pointer, notice: badge, open: button, label, announcement: live })[id as 'p' | 'notice' | 'open' | 'label' | 'announcement'] };
        roots.set(name, shadow);
        return shadow;
      },
    });
    const { AraraCursor } = load('cursor.js', {
      document: {
        querySelectorAll: () => [], createElement,
        documentElement: { append: (...elements: ReturnType<typeof createElement>[]) => elements.forEach(element => { element.isConnected = true; }) },
      },
      chrome: { i18n: { getMessage: (key: string) => key }, runtime: { id: 'extension' } },
      innerWidth: 800, innerHeight: 600,
      getComputedStyle: () => ({ zoom: '1' }),
      matchMedia: () => ({ matches: true }),
      cancelAnimationFrame: vi.fn(), setTimeout, clearTimeout,
    }) as any;
    const logo = readFileSync('extension/arara.svg', 'utf8');
    AraraCursor.render({ active: true, logo });
    AraraCursor.render({ active: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(announcements).toEqual(['agentWorking']);
    expect(roots.get('arara-cursor-status')?.innerHTML).toContain('aria-live="polite"');
    const overlay = roots.get('arara-cursor')?.innerHTML;
    expect(overlay).toContain('padding:12px 16px 9px 12px');
    expect(overlay).toContain('border-radius:0 10px 0 0');
    expect(overlay).toContain('background:rgb(0 0 0 / .8)');
    expect(overlay).not.toContain('::before');
    const ids = [...(overlay ?? '').matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(overlay).toContain(`<span id="logo" aria-hidden="true">${logo}</span><span id="label">`);
    expect(label.textContent).toBe('agentWorking');
    expect(AraraCursor.position).toEqual({ x: 776, y: 576 });
    const pressed = AraraCursor.press();
    expect(classes.add).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    await pressed;
    await AraraCursor.moveTo(100, 120);
    expect(AraraCursor.position).toEqual({ x: 100, y: 120 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(AraraCursor.position).toEqual({ x: 776, y: 576 });
    await AraraCursor.moveTo(100, 120);
    AraraCursor.render({ active: false });
    AraraCursor.render({ active: false });
    await vi.advanceTimersByTimeAsync(100);
    expect(announcements).toEqual(['agentWorking', 'agentFinished']);
    expect(AraraCursor.visible).toBe(false);
  });
  it('focuses the field and waits 500 ms before clearing it and typing the first letter', async () => {
    const events: string[] = [];
    class FakeEvent { type: string; data?: string; key?: string; constructor(type: string, init: Record<string, unknown> = {}) { this.type = type; Object.assign(this, init); } }
    class HTMLInputElement { current = 'old'; get value() { return this.current; } set value(next: string) { this.current = next; } }
    const field = Object.assign(new HTMLInputElement(), {
      tagName: 'INPUT', type: 'text', isContentEditable: false,
      focus: () => events.push('focus'),
      dispatchEvent: (event: FakeEvent) => { if (event.type === 'input') events.push(`input ${event.data ?? 'clear'}`); return true; },
    });
    const { AraraInput } = load('agent-input.js', {
      chrome: {}, HTMLInputElement, HTMLTextAreaElement: HTMLInputElement, HTMLSelectElement: HTMLInputElement,
      Event: FakeEvent, InputEvent: FakeEvent, KeyboardEvent: FakeEvent, MouseEvent: FakeEvent, PointerEvent: FakeEvent,
      setTimeout: (callback: () => void, ms: number) => { events.push(`wait ${ms}`); queueMicrotask(callback); },
    }) as any;
    await AraraInput.fill(field, 'Ab', 0);
    expect(AraraInput.FOCUS_BEFORE_TYPING_MS).toBe(500);
    expect(events.slice(0, 4)).toEqual(['focus', `wait ${AraraInput.FOCUS_BEFORE_TYPING_MS}`, 'focus', 'input clear']);
    expect(events.indexOf('input A')).toBeGreaterThan(events.indexOf(`wait ${AraraInput.FOCUS_BEFORE_TYPING_MS}`));
    expect(field.value).toBe('Ab');
  });
  it('does not draw the pointer when there is no active control session', async () => {
    const { AraraCursor } = load('cursor.js', { document: { querySelectorAll: () => [] } }) as any;
    await AraraCursor.moveTo(15, 20);
    await AraraCursor.press();
    expect(AraraCursor.visible).toBe(false);
  });
  it('rejects a field removed during the focus delay before clearing or typing', async () => {
    const field = { tagName: 'INPUT', type: 'text', isConnected: true, focus: vi.fn() };
    const { AraraInput } = load('agent-input.js', {
      chrome: {}, setTimeout: (callback: () => void) => { field.isConnected = false; queueMicrotask(callback); },
    }) as any;
    await expect(AraraInput.fill(field, 'Arara')).rejects.toThrow('Call take_snapshot again');
    expect(field.focus).toHaveBeenCalledOnce();
  });
  function agent(scroll?: { settled: Promise<void> }) {
    vi.useFakeTimers();
    let listener!: (message: unknown, sender: unknown, reply: (value: unknown) => void) => unknown;
    const box = { left: 0, top: 0, width: 100, height: 30 };
    const element = { isConnected: true, getBoundingClientRect: () => box, querySelectorAll: () => [] };
    const others: Record<string, { isConnected: boolean; getBoundingClientRect: () => typeof box }> = {};
    const moves: [number, number][] = [], events: string[] = [];
    const cursor = { position: { x: 0, y: 0 }, moveTo: vi.fn(async (x: number, y: number) => { moves.push([x, y]); events.push(`move ${x},${y}`); cursor.position = { x, y }; }), chase: vi.fn(async (_aim: unknown, until: Promise<void>) => until), press: vi.fn(async () => { events.push('press'); }), owns: () => false };
    const scope = load('agent.js', {
      document: { addEventListener() {} },
      chrome: { runtime: { id: 'x', sendMessage: vi.fn(async () => undefined), onMessage: { addListener: (fn: typeof listener) => { listener = fn; } } } },
      AraraCursor: cursor,
      AraraDom: { find: (args: { uid?: string }) => { if (args.uid === 'gone') throw new Error('Element gone is gone. Call take_snapshot again.'); return (args.uid && others[args.uid]) || element; }, snapshot: () => '', read: () => 'text', describe: () => 'button', aimAt: (target: unknown) => () => target === element ? { x: 10, y: 10 } : { x: 200 + Object.values(others).indexOf(target as never), y: 50 }, reveal: () => scroll ? { moving: true, settled: scroll.settled } : { moving: false, settled: Promise.resolve() }, settle: async () => {} },
      AraraInput: { delay: async () => {}, click: (target: unknown) => { events.push(`click ${target === element ? 'main' : Object.keys(others).find(key => others[key] === target)}`); }, hover() {}, key() {}, fill: async () => {}, type: async () => {}, typingStep: () => 1 },
      location: { href: 'https://example.test/' }, setTimeout, clearTimeout, performance: { now: () => Date.now() },
    });
    const run = (action: string, args: Record<string, unknown> = { uid: 'u1' }) => new Promise(resolve => listener({ type: 'agentRun', action, args }, {}, resolve));
    return { scope, cursor, moves, events, run, box, others };
  }
  it('leaves parking to the cursor after hovering', async () => {
    const f = agent();
    const done = f.run('hover');
    await vi.advanceTimersByTimeAsync(400);
    await done;
    expect(f.moves).toEqual([[10, 10]]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.moves).toEqual([[10, 10]]);
  });
  it('scrolls smoothly first, lets the cursor follow and answers only after the scroll and the final move', async () => {
    let finish!: () => void;
    const settled = new Promise<void>(resolve => { finish = resolve; });
    const f = agent({ settled });
    let answered = false;
    const done = f.run('click').then(value => { answered = true; return value; });
    await vi.advanceTimersByTimeAsync(1500);
    expect(f.cursor.chase).toHaveBeenCalledOnce();
    expect(f.cursor.chase.mock.calls[0][1]).toBe(settled);
    expect(f.moves).toEqual([]);
    expect(answered).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(400);
    expect(f.moves).toEqual([[10, 10]]);
    expect(f.cursor.press).toHaveBeenCalledOnce();
    expect(answered).toBe(true);
    expect(await done).toMatchObject({ text: expect.stringContaining('click done') });
  });
  it('does not add element movements when a key press follows hovering', async () => {
    const f = agent();
    const first = f.run('hover');
    await vi.advanceTimersByTimeAsync(400); await first;
    const second = f.run('press_key');
    await vi.advanceTimersByTimeAsync(400); await second;
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.moves).toEqual([[10, 10]]);
    const third = f.run('hover');
    await vi.advanceTimersByTimeAsync(400); await third;
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.moves).toEqual([[10, 10], [10, 10]]);
  });
  it('clicks several elements one by one: move, press, click, then the next', async () => {
    const f = agent();
    for (const uid of ['u2', 'u3']) f.others[uid] = { isConnected: true, getBoundingClientRect: () => f.box };
    const done = f.run('click', { uids: ['u1', 'u2', 'u3'] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toMatchObject({ text: expect.stringContaining('Clicked 3 elements, one by one.') });
    expect(f.events).toEqual(['move 10,10', 'press', 'click main', 'move 200,50', 'press', 'click u2', 'move 201,50', 'press', 'click u3']);
  });
  it('only approaches the requested elements in a click batch', async () => {
    const f = agent();
    f.others.u2 = { isConnected: true, getBoundingClientRect: () => ({ left: 190, top: 40, width: 40, height: 20 }) };
    const done = f.run('click', { uids: ['u1', 'u2'] });
    await vi.advanceTimersByTimeAsync(1000); await done;
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.moves).toEqual([[10, 10], [200, 50]]);
  });
  it('does not move back to a clicked element after it moves away', async () => {
    const f = agent();
    const done = f.run('click');
    await vi.advanceTimersByTimeAsync(400); await done;
    f.box.top = 500;
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.moves).toEqual([[10, 10]]);
  });
  it('reports partial progress when an element disappears in the middle', async () => {
    const f = agent();
    f.others.u2 = { isConnected: true, getBoundingClientRect: () => f.box };
    const done = f.run('click', { uids: ['u1', 'gone', 'u2'] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toEqual({ error: 'Clicked 1 of 3. Element gone is gone. Call take_snapshot again.' });
    expect(f.events).toEqual(['move 10,10', 'press', 'click main']);
  });
  it('reads an element out of view: smooth scroll with the cursor chasing it, then the reading pass', async () => {
    let finish!: () => void;
    const settled = new Promise<void>(resolve => { finish = resolve; });
    const f = agent({ settled });
    let answered = false;
    const done = f.run('read').then(value => { answered = true; return value; });
    await vi.advanceTimersByTimeAsync(1500);
    expect(f.cursor.chase).toHaveBeenCalledOnce();
    expect(f.cursor.chase.mock.calls[0][1]).toBe(settled);
    expect(answered).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(10);
    expect(await done).toEqual({ text: 'text' });
    expect(f.cursor.press).not.toHaveBeenCalled();
  });
  it.each(['scroll', 'press_key'])('waits for %s to settle before acknowledging the command', async action => {
    const f = agent();
    let finish!: () => void;
    const settled = new Promise<void>(resolve => { finish = resolve; });
    const input = f.scope.AraraInput as Record<string, unknown>;
    input[action === 'scroll' ? 'scroll' : 'key'] = () => settled;
    let answered = false;
    const done = f.run(action).then(value => { answered = true; return value; });
    await vi.advanceTimersByTimeAsync(500);
    expect(answered).toBe(false);
    finish();
    await vi.advanceTimersByTimeAsync(500);
    expect(await done).toMatchObject({ text: expect.stringContaining(`${action} done.`) });
  });
});

it('advances a visible native overlay with an external clock while WebKit reports its document hidden', async () => {
  vi.useFakeTimers();
  let now = 0;
  const frame = vi.fn();
  const pointer = { style: {}, classList: { add() {}, remove() {} } };
  const host = { isConnected: false, style: {}, attachShadow: () => ({ innerHTML: '', getElementById: (id: string) => id === 'p' ? pointer : null }), remove() { this.isConnected = false; } };
  const document = { hidden: true, querySelectorAll: () => [], createElement: () => host, documentElement: { append: () => { host.isConnected = true; } } };
  const { AraraCursor: cursor } = load('cursor.js', { document, chrome: {}, innerWidth: 800, innerHeight: 600, setTimeout, clearTimeout, getComputedStyle: () => ({ zoom: '1' }), performance: { now: () => now }, requestAnimationFrame: frame, cancelAnimationFrame() {}, matchMedia: () => ({ matches: false }) }) as any;
  cursor.render({ active: true, externalClock: true });
  const moving = cursor.moveTo(700, 400);
  expect(cursor.position).toEqual({ x: 48, y: 48 });
  now = 90; cursor.tick();
  expect(cursor.position).not.toEqual({ x: 48, y: 48 });
  expect(cursor.position).not.toEqual({ x: 700, y: 400 });
  expect(frame).not.toHaveBeenCalled();
  now = 1000; cursor.tick(); await moving;
  expect(cursor.position).toEqual({ x: 700, y: 400 });
  await vi.advanceTimersByTimeAsync(2000);
  now = 3000; cursor.tick();
  expect(cursor.position).toEqual({ x: 700, y: 400 });
  const stopped = cursor.moveTo(10, 20);
  cursor.render({ active: false }); await stopped;
  now = 4000; cursor.tick();
  expect(cursor.position).toEqual({ x: 700, y: 400 });
  cursor.render({ active: true });
  await cursor.moveTo(10, 20);
  expect(cursor.position).toEqual({ x: 10, y: 20 });
});

it('finishes an in-progress cursor movement when Chrome hides the window and stops delivering frames', async () => {
  vi.useFakeTimers();
  const frame = vi.fn(() => 1);
  const stopFrame = vi.fn();
  const listeners = new Map<string, () => void>();
  const pointer = { style: {} };
  const badge = { style: {}, animate: vi.fn(() => ({ cancel: vi.fn() })) };
  const button = { addEventListener: vi.fn() };
  const host = { isConnected: false, style: {}, attachShadow: () => ({ innerHTML: '', getElementById: (id: string) => ({ p: pointer, notice: badge, open: button, label: { textContent: '' } })[id as 'p' | 'notice' | 'open' | 'label'] }) };
  const document = {
    hidden: false, querySelectorAll: () => [], createElement: () => host,
    documentElement: { append: () => { host.isConnected = true; } },
    addEventListener: (name: string, handler: () => void) => listeners.set(name, handler),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  const { AraraCursor: cursor } = load('cursor.js', {
    document, chrome: {}, innerWidth: 800, innerHeight: 600, setTimeout, clearTimeout, performance,
    requestAnimationFrame: frame, cancelAnimationFrame: stopFrame, getComputedStyle: () => ({ zoom: '1' }),
  }) as any;
  cursor.render({ active: true });
  let finished = false;
  const moved = cursor.moveTo(200, 240).then(() => { finished = true; });
  expect(frame).toHaveBeenCalledOnce();
  document.hidden = true;
  listeners.get('visibilitychange')?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(finished).toBe(true);
  expect(cursor.position).toEqual({ x: 200, y: 240 });
  expect(listeners.has('visibilitychange')).toBe(false);
  await moved;
});
