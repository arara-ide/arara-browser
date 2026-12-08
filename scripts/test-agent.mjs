import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { unzipSync } from 'fflate';
import assert from 'node:assert/strict';

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const PAGE = '<!doctype html><title>Form</title><h1>Agent test</h1><input id="name" aria-label="Name"><button id="go" onclick="document.querySelector(\'#out\').textContent=\'Hello \'+document.querySelector(\'#name\').value;console.log(\'clicked\')">Greet</button><p id="out"></p>';
const LONG = '<!doctype html><title>Long</title><div style="height:2400px">Top</div><button id="far" onclick="this.textContent=\'Done\'">Far away</button><div style="height:1200px"></div>';
const LATE = '<!doctype html><title>Late</title><div style="height:2400px">Top</div><input id="late" aria-label="Late field"><div style="height:1200px"></div><script>window.scrolls=0;addEventListener("scroll",()=>window.scrolls++);const late=document.querySelector("#late");late.addEventListener("focus",()=>{window.focusedAt=performance.now();setTimeout(()=>{late.value=""},400)});late.addEventListener("input",()=>{window.firstInput??=performance.now()})</script>';
const MANY = '<!doctype html><title>Many</title><button id="a" onclick="this.dataset.n=(+this.dataset.n||0)+1" style="margin:40px">First</button><button id="b" onclick="this.dataset.n=(+this.dataset.n||0)+1" style="margin:40px 300px">Second</button><div style="height:2200px"></div><button id="c" onclick="this.dataset.n=(+this.dataset.n||0)+1">Third</button><div style="height:1500px"></div>';
const NESTED = '<!doctype html><title>Nested</title><style>html,body{margin:0;height:100%;overflow:hidden}header{height:40px}main{height:calc(100vh - 40px);overflow:auto}section{height:100vh}section:nth-child(1){background:rgb(240,30,30)}section:nth-child(2){background:rgb(30,30,240)}section:nth-child(3){background:rgb(30,240,30)}</style><header>Fixed header</header><main tabindex="0"><section>First</section><section>Second</section><section>Third</section></main>';
const site = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(req.url.includes('nested') ? NESTED : req.url.includes('many') ? MANY : req.url.includes('late') ? LATE : req.url.includes('long') ? LONG : PAGE));
const sitePort = await listen(site);
const queue = [], results = new Map();
const ide = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const reply = value => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  if (req.url === '/arara/hello') return reply({ app: 'arara-code', protocol: 'arara-browser-hub/1' });
  const body = JSON.parse(raw || '{}');
  if (!/^chrome-extension:\/\//.test(req.headers.origin ?? '')) return res.writeHead(403).end();
  if (req.url === '/browser/poll') {
    if (!queue.length) await new Promise(resolve => setTimeout(resolve, 100));
    return reply({ commands: queue.splice(0), ides: 1 });
  }
  if (req.url === '/browser/result') { results.get(body.id)?.(body.result); return reply({}); }
  res.writeHead(404).end();
});
const idePort = await listen(ide);
const profile = await mkdtemp(join(tmpdir(), 'arara-browser-agent-'));
const extension = join(profile, 'extension');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
for (const [name, contents] of Object.entries(unzipSync(await readFile(`dist/arara-browser-${pkg.version}.zip`)))) {
  await mkdir(dirname(join(extension, name)), { recursive: true });
  await writeFile(join(extension, name), contents);
}
const context = await chromium.launchPersistentContext(join(profile, 'user'), { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const url = `http://127.0.0.1:${sitePort}/`;
  const first = await context.newPage(); await first.goto(url);
  const second = await context.newPage(); await second.goto(`${url}?second`);
  await first.bringToFront();
  await worker.evaluate(port => chrome.storage.local.set({ hubPorts: [port] }), idePort);
  let sequence = 0;
  const run = (action, args = {}) => new Promise((resolve, reject) => {
    const id = `c${++sequence}`;
    const timer = setTimeout(() => { results.delete(id); reject(new Error(`Agent action timed out: ${action}`)); }, 15000);
    results.set(id, result => { clearTimeout(timer); results.delete(id); resolve(result); });
    queue.push({ id, client: 'test', action, args });
  });
  const pages = (await run('list_pages')).text.split('\n');
  const firstId = Number(/pageId=(\d+)/.exec(pages.find(line => line.endsWith(url)) ?? '')?.[1]);
  assert.ok(Number.isInteger(firstId), pages.join('\n'));
  const nested = await context.newPage(); await nested.goto(`${url}nested`); await nested.bringToFront();
  const nestedId = Number(/pageId=(\d+) Nested/.exec((await run('list_pages')).text)?.[1]);
  await run('select_page', { pageId: nestedId, bringToFront: false });
  const scrollPosition = () => nested.locator('main').evaluate(element => Math.round(element.scrollTop));
  const screenshotColor = async () => {
    const shot = await run('take_screenshot'); assert.ok(!shot.error, shot.error);
    return nested.evaluate(async data => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
      return Array.from(context.getImageData(Math.round(image.width / 2), Math.round(100 * devicePixelRatio), 1, 1).data).slice(0, 3);
    }, shot.images[0].data);
  };
  assert.deepEqual(await screenshotColor(), [240, 30, 30], 'initial screenshot shows the first section');
  assert.ok(!(await run('scroll', { direction: 'down', amount: 650 })).error);
  assert.ok(await scrollPosition() >= 640, 'scroll moves the inner viewport while the document is locked');
  assert.equal(await nested.evaluate(() => scrollY), 0, 'the document remains fixed');
  assert.ok(!(await run('scroll', { to: 'top' })).error);
  assert.equal(await scrollPosition(), 0);
  assert.ok(!(await run('press_key', { key: 'PageDown' })).error);
  assert.ok(await scrollPosition() > 300, 'synthetic PageDown scrolls the inner viewport');
  assert.ok(!(await run('press_key', { key: 'PageUp' })).error);
  assert.equal(await scrollPosition(), 0);
  assert.ok(!(await run('press_key', { key: 'End' })).error);
  assert.ok(await nested.locator('main').evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) < 2), 'End reaches the bottom before responding');
  assert.deepEqual(await screenshotColor(), [30, 240, 30], 'screenshot updates after scrolling without navigation or clicks');
  assert.ok(!(await run('press_key', { key: 'Home' })).error);
  assert.equal(await scrollPosition(), 0);
  await run('select_page', { pageId: firstId, bringToFront: false });
  const snapshot = await run('take_snapshot');
  const field = /uid=(u\d+) [^\n]*"Name"/.exec(snapshot.text)?.[1], button = /uid=(u\d+) button "Greet"/.exec(snapshot.text)?.[1];
  assert.ok(field && button, snapshot.text);
  const typingStarted = Date.now();
  assert.ok(!(await run('fill', { uid: field, value: 'Arara' })).error);
  const typingMs = Date.now() - typingStarted;
  assert.ok(typingMs >= 5 * 25, `typing finished after the 2000 cpm animation (${typingMs} ms)`);
  assert.equal(await first.locator('#name').inputValue(), 'Arara');
  assert.ok(!(await run('click', { uid: button })).error);
  assert.equal(await first.locator('#out').innerText(), 'Hello Arara');
  assert.match((await run('read', { selector: '#out' })).text, /Hello Arara/);
  assert.match((await run('list_console_messages')).text, /clicked/);
  assert.equal((await run('evaluate_script', { function: '() => document.title' })).text, '"Form"');
  assert.equal(await first.locator('arara-cursor').count(), 1);
  assert.equal(await second.locator('arara-cursor').count(), 1);
  const far = await context.newPage(); await far.goto(`${url}long`);
  await far.bringToFront();
  const farId = Number(/pageId=(\d+) Long/.exec((await run('list_pages')).text)?.[1]);
  await run('select_page', { pageId: farId, bringToFront: false });
  const farUid = /uid=(u\d+) button "Far away"/.exec((await run('take_snapshot')).text)?.[1];
  assert.ok(farUid);
  const scrollStarted = Date.now();
  assert.ok(!(await run('click', { uid: farUid })).error);
  const scrollMs = Date.now() - scrollStarted;
  assert.equal(await far.locator('#far').innerText(), 'Done');
  assert.ok(await far.evaluate(() => scrollY) > 1500, 'scrolled to the button');
  assert.ok(await far.evaluate(() => { const box = document.querySelector('#far').getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }), 'button visible when the click returned');
  assert.ok(scrollMs >= 300, `the click waited for the smooth scroll and the cursor (${scrollMs} ms)`);
  const late = await context.newPage(); await late.goto(`${url}late`);
  await late.bringToFront();
  const lateId = Number(/pageId=(\d+) Late/.exec((await run('list_pages')).text)?.[1]);
  await run('select_page', { pageId: lateId, bringToFront: false });
  const lateUid = /uid=(u\d+) [^\n]*"Late field"/.exec((await run('take_snapshot')).text)?.[1];
  assert.ok(lateUid);
  assert.ok(!(await run('fill', { uid: lateUid, value: 'Arara' })).error);
  await late.waitForTimeout(600);
  const typed = await late.evaluate(() => ({ value: document.querySelector('#late').value, wait: Math.round(window.firstInput - window.focusedAt), scrolls: window.scrolls, y: Math.round(scrollY) }));
  assert.equal(typed.value, 'Arara', `no letter lost when the page resets the field right after focus (${JSON.stringify(typed)})`);
  assert.ok(typed.wait >= 480, `waited at least 500 ms after focus before typing (${typed.wait} ms)`);
  assert.ok(typed.y > 1500 && typed.scrolls > 3, `scrolled smoothly to the field before typing (${JSON.stringify(typed)})`);
  await late.evaluate(() => {
    const field = document.querySelector('#late');
    field.blur();
    field.addEventListener('focus', () => setTimeout(() => {
      const next = field.cloneNode(); next.value = 'old'; field.replaceWith(next);
    }, 400), { once: true });
  });
  const replaced = await run('fill', { uid: lateUid, value: 'Replacement' });
  assert.match(replaced.error, /take_snapshot/);
  assert.equal(await late.locator('#late').inputValue(), 'old');
  const newUid = /uid=(u\d+) [^\n]*"Late field"/.exec((await run('take_snapshot')).text)?.[1];
  assert.ok(!(await run('fill', { uid: newUid, value: 'Arara' })).error);
  assert.equal(await late.locator('#late').inputValue(), 'Arara');
  const many = await context.newPage(); await many.goto(`${url}many`);
  await many.bringToFront();
  const manyId = Number(/pageId=(\d+) Many/.exec((await run('list_pages')).text)?.[1]);
  await run('select_page', { pageId: manyId, bringToFront: false });
  const manySnapshot = (await run('take_snapshot')).text;
  const manyUid = name => new RegExp(`uid=(u\\d+) button "${name}"`).exec(manySnapshot)?.[1];
  const manyTab = await worker.evaluate(() => chrome.tabs.query({ title: 'Many' }).then(tabs => tabs[0].id));
  const isolated = func => worker.evaluate(([tabId, source]) => chrome.scripting.executeScript({ target: { tabId }, func: new Function(`return (${source})()`) }).then(result => result[0].result), [manyTab, func.toString()]);
  await isolated(() => {
    const cursor = globalThis.AraraCursor; globalThis.__events = [];
    for (const name of ['moveTo', 'press']) { const original = cursor[name]; cursor[name] = (...args) => { const done = original(...args); Promise.resolve(done).then(() => __events.push({ kind: name, x: cursor.position.x, y: cursor.position.y })); return done; }; }
    document.addEventListener('click', event => __events.push({ kind: 'click', id: event.target.id, x: cursor.position.x, y: cursor.position.y, scrollY: Math.round(scrollY) }), true);
    return true;
  });
  const events = () => isolated(() => globalThis.__events.splice(0));
  const animatedClicks = list => {
    const clicks = list.filter(event => event.kind === 'click');
    for (const click of clicks) {
      const before = list.slice(0, list.indexOf(click));
      const press = before.findLast(event => event.kind === 'press'), move = before.findLast(event => event.kind === 'moveTo');
      assert.ok(press && move && before.lastIndexOf(press) > before.lastIndexOf(clicks[clicks.indexOf(click) - 1] ?? {}), `cursor moved and pressed before clicking ${click.id}: ${JSON.stringify(list)}`);
      assert.deepEqual([press.x, press.y], [click.x, click.y], `click on ${click.id} happens where the cursor landed`);
    }
    return clicks;
  };
  assert.match((await run('click', { uids: [manyUid('First'), manyUid('Third'), manyUid('Second')] })).text, /Clicked 3 elements, one by one/);
  const ordered = animatedClicks(await events());
  assert.deepEqual(ordered.map(click => click.id), ['a', 'c', 'b'], 'one by one, in the requested order');
  assert.ok(ordered[1].scrollY > 1500 && ordered[2].scrollY < ordered[1].scrollY, 'scrolled to each element before its click');
  assert.deepEqual(await many.evaluate(() => ['a', 'b', 'c'].map(id => document.getElementById(id).dataset.n)), ['1', '1', '1']);
  const scripted = await run('evaluate_script', { function: "() => { document.querySelectorAll('button').forEach(button => button.click()); document.querySelector('#a').dispatchEvent(new MouseEvent('click', { bubbles: true })); return 4; }" });
  assert.match(scripted.text, /^4\nThe script's clicks were made afterwards by the cursor, one by one: click done\. Clicked 4 elements, one by one\./);
  assert.deepEqual(animatedClicks(await events()).map(click => click.id), ['a', 'b', 'c', 'a'], 'clicks from evaluate_script also go through the cursor');
  assert.deepEqual(await many.evaluate(() => ['a', 'b', 'c'].map(id => document.getElementById(id).dataset.n)), ['3', '2', '2']);
  assert.equal(await many.locator('[data-arara-click]').count(), 0, 'temporary markers are removed');
  await run('read', { selector: '#a' });
  await many.waitForFunction(() => scrollY < 50);
  await isolated(() => { globalThis.__chase = []; const cursor = globalThis.AraraCursor, original = cursor.chase; cursor.chase = (...args) => { const start = { ...cursor.position }; const done = original(...args); globalThis.__chase.push({ start, scrollY: Math.round(scrollY) }); done.then(() => globalThis.__chase.push({ end: { ...cursor.position }, scrollY: Math.round(scrollY) })); return done; }; return true; });
  const readStarted = Date.now();
  assert.match((await run('read', { selector: '#c' })).text, /Third/);
  assert.ok(Date.now() - readStarted >= 300, 'read waited for the smooth scroll');
  assert.ok(await many.evaluate(() => { const box = document.querySelector('#c').getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }), 'element visible after read');
  const chase = await isolated(() => globalThis.__chase);
  assert.equal(chase.length, 2, `cursor chased the element during the scroll: ${JSON.stringify(chase)}`);
  assert.ok(chase[0].scrollY < 100 && chase[1].scrollY > 1500, 'chase spans the whole scroll');
  await events();
  const farTab = await worker.evaluate(() => chrome.tabs.query({ title: 'Long' }).then(tabs => tabs[0].id));
  await worker.evaluate(id => chrome.tabs.setZoom(id, 2), farTab);
  assert.equal(await worker.evaluate(id => globalThis.AraraTabs.hello(id).then(state => state.zoom), farTab), 2);
  await first.bringToFront();
  await run('select_page', { pageId: firstId, bringToFront: false });
  const shot = await run('take_screenshot');
  assert.equal(shot.images?.[0]?.mimeType, 'image/png');
  console.log(`Agent in the user's tabs (snapshot, fill, click, read, console, script, screenshot, nested viewport scroll, PageUp/PageDown/Home/End, screenshot pixels after scroll, cursor in 2 tabs, smooth scroll before click, fill waits 500 ms after focus with smooth scroll, several clicks one by one with scroll, script clicks through the cursor, read with smooth scroll and cursor chase, zoom-aware size): PASS (Chromium ${context.browser()?.version() ?? ''})`);
} finally {
  await context.close(); site.closeAllConnections(); ide.closeAllConnections(); site.close(); ide.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
