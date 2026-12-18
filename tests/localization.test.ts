import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
const catalogs = ['en', 'pt_BR', 'es'].map(locale => JSON.parse(readFileSync(`extension/_locales/${locale}/messages.json`, 'utf8')) as Record<string, { message: string }>);
it('ships complete native Chrome catalogs with matching substitution parameters', () => {
  const params = (text: string) => [...text.matchAll(/\$\d+/g)].map(match => match[0]).sort();
  for (const catalog of catalogs) {
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(catalogs[0]).sort());
    for (const [key, entry] of Object.entries(catalogs[0])) {
      expect(catalog[key].message.trim(), key).not.toBe('');
      expect(params(catalog[key].message), key).toEqual(params(entry.message));
    }
  }
  const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
  expect(manifest.default_locale).toBe('en');
  for (const ref of JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)) expect(catalogs[0][ref[1]], ref[1]).toBeDefined();
});
it('resolves every static popup and runtime reference from the native catalogs', () => {
  for (const file of ['popup.js', 'background.js', 'agent.js', 'agent-tabs.js', 'agent-worker.js', 'agent-input.js', 'agent-dom.js', 'cursor.js']) {
    for (const ref of readFileSync(`extension/${file}`, 'utf8').matchAll(/(?:chrome\.i18n\.getMessage\(|\bmessage\(|setText\('[^']+',\s*)'([^']+)'/g)) expect(catalogs[0][ref[1]], `${file}: ${ref[1]}`).toBeDefined();
  }
  for (const ref of readFileSync('extension/popup.html', 'utf8').matchAll(/data-i18n="([^"]+)"/g)) expect(catalogs[0][ref[1]], ref[1]).toBeDefined();
});

it('includes the Arara settings path and a short version label in each locale', () => {
  for (const [index, settings] of ['Settings', 'Configurações', 'Configuración'].entries()) {
    expect(catalogs[index].uiLanguage.message).toBe(['en', 'pt-BR', 'es'][index]);
    expect(catalogs[index].extensionName.message).toBe('Arara Browser');
    expect(catalogs[index].outdatedRefusal.message).toContain(settings);
    expect(catalogs[index].detailSearching.message).toContain('Arara Code');
    expect(catalogs[index].installedVersion.message).toMatch(/^\S+ \$1$/);
  }
  expect(catalogs[1].updateCurrent.message).toBe('Atualizado');
  expect(catalogs[1].updatePending.message).toBe('ATUALIZAÇÃO PENDENTE');
  expect(catalogs[1].statusConnected.message).toBe('Conectado');
});

type StorageChanges = Record<string, { newValue?: unknown }>;
const translate = (key: string, value?: string) => (catalogs[1][key]?.message ?? key).replace('$1', value ?? '');
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function popup(overrides: Record<string, unknown> = {}, reads: { local?: () => Promise<unknown>; session?: () => Promise<unknown>; release?: () => Promise<unknown> } = {}, userAgent = 'Firefox/130') {
  const node = () => ({ value: '', textContent: '', title: '', hidden: false, disabled: false, type: 'password', dataset: {} as Record<string, string>, classList: { toggle() {} }, setAttribute() {}, removeAttribute() {}, focus: vi.fn(), contains: () => false, onclick: null as null | (() => Promise<void>), oninput: null as null | (() => void), onsubmit: null as null | ((event: { preventDefault: () => void }) => Promise<void>) });
  const elements: Record<string, ReturnType<typeof node>> = Object.fromEntries(['logo', 'connection', 'detail', 'ides', 'update-status', 'update', 'sites', 'sites-status', 'sites-result', 'sites-help', 'version', 'update-result'].map(id => [id, node()]));
  const update = { version: '0.3.1', url: 'https://example.test/extension.zip', xpi: 'https://example.test/extension.xpi' };
  const downloads: string[] = [];
  const sendMessage = vi.fn(async (msg: { type: string }) => {
    if (msg.type === 'releaseCheck') return reads.release ? reads.release() : { update, failed: false };
    if (msg.type === 'wake') return { ok: true };
    throw new Error('Could not establish connection. Receiving end does not exist.');
  });
  const storageListeners: Array<(change: StorageChanges, area: string) => void> = [];
  const local = { get: reads.local ?? (async () => ({})) };
  const session = { get: reads.session ?? (async () => ({})) };
  const chrome = {
    i18n: { getUILanguage: () => 'pt-BR', getMessage: translate },
    runtime: { sendMessage, getManifest: () => ({ version: '0.2.7' }) },
    storage: { local, session, onChanged: { addListener(listener: (change: StorageChanges, area: string) => void) { storageListeners.push(listener); } } },
    tabs: {
      query: vi.fn(async () => [{ id: 7 }]),
      update: vi.fn(async (_id: number, { url }: { url: string }) => { downloads.push(url); }),
      create: vi.fn(async ({ url }: { url: string }) => { downloads.push(url); }),
    },
    permissions: { contains: async () => true, getAll: async () => ({ origins: [] }), onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
  };
  Object.assign(chrome, overrides);
  const document = { documentElement: { lang: '' }, activeElement: null, querySelectorAll: () => [], getElementById: (id: string) => elements[id] };
  runInNewContext(readFileSync('extension/popup.js', 'utf8'), {
    document,
    navigator: { userAgent },
    chrome, atob, btoa, setTimeout: vi.fn(), clearTimeout: vi.fn(),
  });
  const emit = (area: string, key: string, newValue?: unknown) => storageListeners.forEach(listener => listener({ [key]: { newValue } }, area));
  return { elements, downloads, update, document, emit, chrome, sendMessage };
}

it('opens the Arara Browser update in Arara Code instead of downloading, and asks the background to connect right away, without any code field', async () => {
  const { elements, downloads, chrome, sendMessage } = popup();
  await flush();
  expect(sendMessage).toHaveBeenCalledWith({ type: 'wake' });
  expect(elements.update.hidden).toBe(false);
  await elements.update.onclick!();
  expect(chrome.tabs.update).toHaveBeenCalledWith(7, { url: 'arara-code://arara.arara-ai/browser/update?browser=firefox' });
  expect(chrome.tabs.create).not.toHaveBeenCalled();
  expect(downloads).toEqual(['arara-code://arara.arara-ai/browser/update?browser=firefox']);
  expect(elements['update-result'].textContent).toBe(translate('updateOpened'));
  expect(readFileSync('extension/popup.html', 'utf8')).not.toMatch(/<input|<form/);
});

it('targets the Chromium update and falls back to a new tab without an active tab', async () => {
  const { elements, chrome } = popup({}, {}, 'Chrome/130');
  chrome.tabs.query.mockResolvedValueOnce([]);
  await flush();
  await elements.update.onclick!();
  expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'arara-code://arara.arara-ai/browser/update?browser=chromium' });
  expect(chrome.tabs.update).not.toHaveBeenCalled();
});

it('shows a cached pending update as soon as the popup opens, before the background answers', async () => {
  const pending = () => new Promise(() => {});
  const { elements } = popup({}, { release: pending, local: async () => ({ releaseCheck: { current: '0.2.7', update: { version: '0.3.1' }, failed: false } }) });
  await flush();
  expect(elements.update.hidden).toBe(false);
  expect(elements['update-status'].hidden).toBe(true);
});

it('ignores a cached update for another installed version or one read after the background answer', async () => {
  const stale = popup({}, { release: () => new Promise(() => {}), local: async () => ({ releaseCheck: { current: '0.2.6', update: { version: '0.2.7' } } }) });
  await flush();
  expect(stale.elements.update.hidden).toBe(true);
  let read!: (value: unknown) => void;
  const late = popup({}, { release: async () => ({ update: null, failed: false }), local: () => new Promise(resolve => { read = resolve; }) });
  await flush();
  read({ releaseCheck: { current: '0.2.7', update: { version: '0.3.1' } } });
  await flush();
  expect(late.elements.update.hidden).toBe(true);
  expect(late.elements['update-status'].hidden).toBe(false);
});

it('shows a friendly searching state, then connected with the Arara Code windows, and goes back when the heartbeat stops', async () => {
  const { elements, emit } = popup();
  await flush();
  expect(elements.connection.textContent).toBe(translate('statusSearching'));
  expect(elements.detail.textContent).toBe(translate('detailSearching'));
  expect(elements.logo.dataset.state).toBe('searching');
  expect(elements.ides.hidden).toBe(true);
  emit('session', 'connectionStatus', { ok: true, ides: 1, time: Date.now() });
  expect(elements.connection.textContent).toBe(translate('statusConnected'));
  expect(elements.detail.textContent).toBe(translate('detailConnected'));
  expect(elements.logo.dataset.state).toBe('connected');
  expect(elements.ides).toMatchObject({ hidden: false, textContent: translate('idesOne', '1') });
  emit('session', 'connectionStatus', { ok: true, ides: 3, time: Date.now() });
  expect(elements.ides.textContent).toBe(translate('idesOther', '3'));
  emit('session', 'connectionStatus', { ok: true, ides: 3, time: Date.now() - 30000 });
  expect(elements.connection.textContent).toBe(translate('statusSearching'));
  emit('session', 'connectionStatus', { ok: false, time: Date.now() });
  expect(elements.logo.dataset.state).toBe('searching');
  expect(elements.ides.hidden).toBe(true);
});

it('uses a recent connection snapshot before the first heartbeat event', async () => {
  const { elements } = popup({}, { session: async () => ({ connectionStatus: { ok: true, ides: 2, time: Date.now() } }) });
  await flush();
  expect(elements.connection.textContent).toBe(translate('statusConnected'));
  expect(elements.ides.textContent).toBe(translate('idesOther', '2'));
});

it('updates partial and full site access after denial, grant and revocation without touching connection feedback', async () => {
  let origins = ['https://example.test/*'];
  const listeners: Array<() => void> = [];
  const event = { addListener: (listener: () => void) => listeners.push(listener) };
  const request = vi.fn(async () => false);
  const { elements } = popup({ permissions: {
    contains: async () => origins.includes('<all_urls>'),
    getAll: async () => ({ origins }),
    request,
    onAdded: event,
    onRemoved: event,
  } });
  await flush();
  expect(elements['sites-status'].textContent).toBe(translate('sitesPartial'));
  await elements.sites.onclick!();
  expect(request).toHaveBeenCalledWith({ origins: ['<all_urls>'] });
  expect(elements['sites-result'].textContent).toBe(translate('sitesDenied'));
  for (const [next, label, hidden] of [[['<all_urls>'], 'sitesGranted', true], [[], 'sitesUnavailable', false]] as const) {
    origins = [...next];
    listeners.forEach(listener => listener());
    await flush();
    expect(elements['sites-status'].textContent).toBe(translate(label));
    expect(elements.sites.hidden).toBe(hidden);
  }
});

it('shows the update blocker even when connected, uses a cached update on check failure and handles a failure to open Arara Code', async () => {
  const { elements, emit, update } = popup({ tabs: { query: async () => [{ id: 7 }], update: async () => { throw new Error('Raw browser error'); } } });
  await flush();
  emit('session', 'connectionStatus', { ok: true, ides: 1, time: Date.now() });
  emit('local', 'releaseCheck', { current: '0.2.7', update, failed: true });
  expect(elements.connection.textContent).toBe(translate('statusConnected'));
  expect(elements.version.textContent).toBe('Versão 0.2.7');
  expect(elements['update-status'].hidden).toBe(true);
  expect(elements.update.hidden).toBe(false);
  await elements.update.onclick!();
  expect(elements['update-result'].textContent).toBe(translate('updateOpenFailed'));
  expect(elements.update.disabled).toBe(false);
});

it('shows the current badge only after a successful update check', async () => {
  const { elements, emit } = popup();
  expect(elements['update-status'].hidden).toBe(true);
  await flush();
  emit('local', 'releaseCheck', { current: '0.2.7', update: null });
  expect(elements['update-status']).toMatchObject({ textContent: 'Atualizado', hidden: false });
  expect(elements.update.hidden).toBe(true);
  emit('local', 'releaseCheck', { current: '0.2.7', update: null, failed: true });
  expect(elements['update-status'].hidden).toBe(true);
  expect(elements.version.title).toBe(translate('updateFailed', '0.2.7'));
});
