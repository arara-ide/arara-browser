import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Script } from 'node:vm';
import { unzipSync } from 'fflate';

const folder = await mkdtemp(join(tmpdir(), 'arara-browser-firefox-'));
let finish, fail, child, timer;
const completion = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
const site = createServer(async (req, res) => {
  if (req.url === '/result' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const result = JSON.parse(body);
    res.end('ok');
    if (result.error) fail(new Error(result.error));
    else finish(result);
    return;
  }
  if (req.url.startsWith('/step/')) await new Promise(resolve => setTimeout(resolve, req.url === '/step/link' ? 900 : 180));
  if (req.url === '/ready.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end("setTimeout(() => { const button = document.createElement('button'); button.id = 'ready'; button.disabled = true; document.body.append(button); setTimeout(() => { button.disabled = false; button.textContent = 'Enabled'; }, 350); }, 200);");
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'" });
  if (req.url === '/step/link') return res.end('<!doctype html><title>Destination</title><h1>Arrived</h1><script src="/ready.js"></script>');
  res.end('<!doctype html><title>Firefox agent fixture</title><h1>Strict CSP</h1><input id="name" aria-label="Name"><button id="go">Go</button><a id="next" href="/step/link">Next</a>');
});
try {
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${site.address().port}`;
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const extension = join(folder, 'extension');
  const artifact = process.env.ARARA_BROWSER_PACKAGE ?? `dist/arara-browser-${pkg.version}.xpi`;
  for (const [name, bytes] of Object.entries(unzipSync(await readFile(artifact)))) {
    await mkdir(dirname(join(extension, name)), { recursive: true });
    await writeFile(join(extension, name), bytes);
  }
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.content_scripts = [];
  manifest.background.scripts.push('firefox-test.js');
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(extension, 'firefox-test.js'), `
    (async () => {
      const report = value => fetch(${JSON.stringify(url + '/result')}, { method: 'POST', body: JSON.stringify(value) });
      const check = (value, message) => { if (!value) throw new Error(message); };
      const run = async (action, args = {}) => {
        const result = await AraraAgent.execute({ action, args, separateWindow: true });
        if (result.error) throw new Error(action + ': ' + result.error);
        return result.text;
      };
      const selectedFrom = pages => Number(/^\\* pageId=(\\d+)/m.exec(pages)?.[1]);
      try {
        const saved = await chrome.storage.local.get('testTab');
        if (saved.testTab) {
          const [state] = await chrome.scripting.executeScript({ target: { tabId: saved.testTab }, func: () => ({ value: document.querySelector('#name').value, clicks: document.querySelector('#go').dataset.clicks }) });
          check(state.result.value === 'Firefox' && state.result.clicks === '1', 'work tab form survives extension reload');
          await run('select_page', { pageId: saved.testTab });
          check((await run('take_snapshot')).includes('Firefox agent fixture'), 'snapshot after extension reload');
          const fresh = selectedFrom(await run('list_pages'));
          const [overlay] = await chrome.scripting.executeScript({ target: { tabId: fresh }, func: () => document.querySelectorAll('arara-cursor').length });
          check(overlay.result === 1, 'exactly one cursor after reinjection');
          await report({ ok: true });
          return;
        }
        const personal = await chrome.tabs.create({ url: ${JSON.stringify(url)} });
        const id = selectedFrom(await run('new_page', { url: ${JSON.stringify(url)} }));
        check((await chrome.tabs.get(id)).windowId === personal.windowId, 'new tab opens alongside the personal tab');
        await AraraAgent.execute({ client: 'shared', action: 'select_page', args: { pageId: id } });
        const sharedSnapshot = await AraraAgent.execute({ client: 'shared', action: 'take_snapshot' });
        check(!sharedSnapshot.error, sharedSnapshot.error);
        const current = await chrome.tabs.get(id);
        check(current.active && current.windowId === personal.windowId, 'default keeps control in the same window');
        await AraraAgent.finish('shared');
        check((await chrome.tabs.get(personal.id)).active, 'finishing gives the original tab back');
        const [draft] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => {
          document.querySelector('#name').value = 'Unsaved draft';
          return performance.timeOrigin;
        } });
        await run('take_snapshot');
        const tab = await chrome.tabs.get(id);
        check(tab.windowId !== personal.windowId, 'first action moves the tab to a separate window');
        check((await chrome.tabs.get(personal.id)).active, 'personal tab stays active in its window');
        const [moved] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => ({ origin: performance.timeOrigin, value: document.querySelector('#name').value }) });
        check(moved.result.origin === draft.result && moved.result.value === 'Unsaved draft', 'moving the original tab preserves the loaded page and unsaved draft');
        const other = async (action, args) => {
          const reply = await AraraAgent.execute({ client: 'second', action, args, separateWindow: true });
          check(!reply.error, reply.error);
          return reply.text;
        };
        const otherId = selectedFrom(await other('new_page', { url: ${JSON.stringify(url)} }));
        await other('take_snapshot');
        check(otherId !== id && (await chrome.tabs.get(otherId)).windowId === tab.windowId, 'two conversations share one work window');
        check(selectedFrom(await run('list_pages')) === id, 'original selection retained');
        await other('click', { selector: '#next' });
        check((await other('read', { selector: 'h1' })).includes('Arrived'), 'click waits for the next document');
        await other('wait_for', { selector: '#ready', enabled: true, timeout: 4000 });
        check((await other('read', { selector: '#ready' })).includes('Enabled'), 'new control is enabled');
        await other('close_page', { pageId: otherId });
        for (let step = 1; step <= 10; step++) {
          const destination = ${JSON.stringify(url)} + '/step/' + step;
          const navigation = await run('navigate_page', { url: destination });
          check(navigation.includes('url: ' + destination), 'stale navigation: ' + navigation);
          check((await run('read', { selector: 'h1' })).includes('Strict CSP'), 'read after navigation ' + step);
        }
        await run('navigate_page', { type: 'reload' });
        const send = chrome.tabs.sendMessage.bind(chrome.tabs);
        chrome.tabs.sendMessage = (id, message, ...rest) => message.type === 'agentRun' ? Promise.reject(new Error('No content message reply')) : send(id, message, ...rest);
        const snapshot = await run('take_snapshot');
        check(snapshot.includes('Strict CSP'), 'recovery injects the packaged page agent under strict CSP');
        const field = /uid=(u\\d+) input\\[text\\] "Name"/.exec(snapshot)?.[1];
        const button = /uid=(u\\d+) button "Go"/.exec(snapshot)?.[1];
        check(field && button, 'snapshot exposes controls');
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.querySelector('#go').addEventListener('click', event => { event.currentTarget.dataset.clicks = String(Number(event.currentTarget.dataset.clicks || 0) + 1); event.currentTarget.textContent = 'Clicked'; }) });
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
          const first = document.createElement('button');
          first.id = 'begin';
          first.onclick = () => {
            first.dataset.count = String(Number(first.dataset.count || 0) + 1);
            setTimeout(() => {
              const next = document.createElement('button');
              next.id = 'later';
              next.disabled = true;
              document.body.append(next);
              setTimeout(() => {
                const replacement = next.cloneNode();
                replacement.disabled = false;
                replacement.onclick = () => { first.textContent = 'Completed ' + first.dataset.count; };
                next.replaceWith(replacement);
              }, 220);
            }, 150);
          };
          document.body.append(first);
        } });
        await run('click', { elements: [{ selector: '#begin' }, { selector: '#later' }] });
        check((await run('read', { selector: '#begin' })).includes('Completed 1'), 'delayed batch without replay');
        await run('fill', { uid: field, value: 'Firefox' });
        await run('click', { uid: button });
        check((await run('read', { selector: '#go' })).includes('Clicked'), 'read after click');
        await run('press_key', { key: 'Escape' });
        const [personalState] = await chrome.scripting.executeScript({ target: { tabId: personal.id }, func: () => ({ value: document.querySelector('#name').value, cursors: document.querySelectorAll('arara-cursor').length }) });
        check(personalState.result.value === '' && personalState.result.cursors === 0, 'personal tab receives no input or overlay');
        await chrome.storage.local.set({ testTab: tab.id });
        chrome.runtime.reload();
      } catch (error) { await report({ error: String(error.message || error) + '\\n' + String(error.stack || '') }); }
    })();
  `);
  new Script(await readFile(join(extension, 'firefox-test.js'), 'utf8'), { filename: 'firefox-test.js' });
  const binary = process.env.ARARA_FIREFOX_BINARY ?? (process.platform === 'darwin' ? '/Applications/Firefox.app/Contents/MacOS/firefox' : 'firefox');
  const command = ['exec', '--yes', '--package=web-ext@10.8.0', '--', 'web-ext', 'run', '--no-config-discovery', '--source-dir', extension, '--firefox', binary, '--no-reload', '--no-input', '--args=-headless'];
  child = process.env.npm_execpath
    ? spawn(process.execPath, [process.env.npm_execpath, ...command], { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn('npm', command, { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  child.on('error', fail);
  child.on('exit', code => { if (code) fail(new Error(`Firefox runner exited ${code}: ${output}`)); });
  timer = setTimeout(() => fail(new Error(`Firefox test timed out: ${output}`)), 60000);
  assert.deepEqual(await completion, { ok: true });
  console.log('Firefox packaged agent: 20 navigation/read steps, shared work window for two conversations, slow link, enabled control, personal tab preserved, strict CSP, missing content scripts, unavailable message replies, snapshot, fill, one click, read, key, reload and one cursor: PASS');
} finally {
  clearTimeout(timer);
  if (child?.pid) {
    if (process.platform === 'win32') child.kill();
    else { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
  }
  site.closeAllConnections();
  site.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
