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
const queue = [], results = new Map(), reveals = [];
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
  if (req.url === '/browser/reveal') { reveals.push(body.id); return reply({ ok: true }); }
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
const context = await chromium.launchPersistentContext(join(profile, 'user'), { channel: 'chromium', headless: true, viewport: null, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const url = `http://127.0.0.1:${sitePort}/`;
  const first = await context.newPage(); await first.goto(url);
  const second = await context.newPage(); await second.goto(`${url}?second`);
  await first.bringToFront();
  await worker.evaluate(port => chrome.storage.local.set({ hubPorts: [port] }), idePort);
  let sequence = 0;
  const run = (action, args = {}, reveal = false, client = 'test', separateWindow = true) => new Promise((resolve, reject) => {
    const id = `c${++sequence}`;
    const timer = setTimeout(() => { results.delete(id); reject(new Error(`Agent action timed out: ${action}`)); }, 15000);
    results.set(id, result => { clearTimeout(timer); results.delete(id); resolve(result); });
    queue.push({ id, client, action, args, reveal, separateWindow });
  });
  const selectedFrom = pages => Number(/^\* pageId=(\d+)/m.exec(pages)?.[1]);
  const idFor = page => worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, page.url());
  const moveToWorkWindow = async page => {
    const id = await idFor(page);
    const original = await worker.evaluate(id => chrome.tabs.get(id), id);
    await run('select_page', { pageId: id });
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const result = await run('take_snapshot');
    assert.ok(!result.error, result.error);
    const workId = selectedFrom((await run('list_pages')).text);
    assert.equal(workId, id, 'the moved tab keeps its original ID');
    assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin, 'moving the tab does not reload its document');
    const state = await worker.evaluate(async id => {
      const { windowId } = await chrome.tabs.get(id);
      return { windowId, focused: (await chrome.windows.get(windowId)).focused };
    }, workId);
    assert.notEqual(state.windowId, original.windowId);
    assert.equal(state.focused, false, 'opening the work window keeps focus on the user window');
    assert.equal(await worker.evaluate(async id => (await chrome.windows.get(id)).id, original.windowId), original.windowId);
    return { work: page, workId, result };
  };
  const checkSharedWindow = async () => {
    const userId = await idFor(first);
    const shared = (client, action, args) => run(action, args, false, client, false);
    const finish = client => worker.evaluate(value => globalThis.AraraAgent.finish(value), client);
    const activate = tabId => worker.evaluate(id => chrome.tabs.update(id, { active: true }), tabId);
    const state = tabId => worker.evaluate(id => chrome.tabs.get(id), tabId);
    const clients = ['left', 'right'];
    const pages = await Promise.all(clients.map(async client => {
      const page = await context.newPage();
      await page.goto(`${url}?shared-${client}`);
      await page.evaluate(() => {
        const input = document.querySelector('#name');
        input.addEventListener('focus', () => { window.started = Date.now(); });
        input.addEventListener('input', () => { window.typed = Date.now(); });
      });
      const pageId = await idFor(page);
      await shared(client, 'select_page', { pageId });
      return { client, pageId, page };
    }));
    const { windowId } = await activate(userId);
    const fills = await Promise.all(clients.map(client => shared(client, 'fill', { selector: '#name', value: client })));
    for (const result of fills) assert.ok(!result.error, result.error);
    const intervals = [];
    for (const { page, pageId, client } of pages) {
      assert.equal((await state(pageId)).windowId, windowId);
      assert.equal(await page.locator('#name').inputValue(), client);
      intervals.push(await page.evaluate(() => [window.started, window.typed]));
    }
    intervals.sort((a, b) => a[0] - b[0]);
    assert.ok(intervals[0][1] <= intervals[1][0], 'the second field only receives focus after the first finishes typing');
    await finish('left');
    assert.equal((await state(userId)).active, false, 'the second conversation still uses this window');
    await finish('right');
    assert.equal((await state(userId)).active, true, 'finishing restores the original tab');
    await shared('left', 'take_snapshot');
    assert.equal((await state(pages[0].pageId)).active, true);
    await activate(pages[1].pageId);
    await activate(pages[0].pageId);
    await finish('left');
    assert.equal((await state(pages[0].pageId)).active, true, 'manual switching cancels restoration even when the user switches back');
    await activate(userId);
    await Promise.all(pages.map(({ page }) => page.close()));
    console.log('Same-window typing queue, task completion and manual focus: PASS');
  };
  await checkSharedWindow();
  const originalForm = first;
  await originalForm.locator('#name').fill('Personal draft');
  const originalNested = await context.newPage(); await originalNested.goto(`${url}nested`);
  const { work: nested } = await moveToWorkWindow(originalNested);
  await nested.locator('arara-cursor').waitFor({ state: 'attached' });
  const inspector = await context.newCDPSession(nested);
  const { root } = await inspector.send('DOM.getDocument');
  const cursorNode = () => inspector.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'arara-cursor' });
  const initialCursor = await cursorNode();
  const { node: initialNode } = await inspector.send('DOM.describeNode', { nodeId: initialCursor.nodeId, depth: 2, pierce: true });
  const initialNotice = initialNode.shadowRoots[0].children.find(child => child.attributes?.includes('notice'));
  const { object: noticeObject } = await inspector.send('DOM.resolveNode', { backendNodeId: initialNotice.backendNodeId });
  const settled = await inspector.send('Runtime.callFunctionOn', {
    objectId: noticeObject.objectId,
    functionDeclaration: 'function () { return Promise.all(this.getAnimations().map(animation => animation.finished)); }',
    awaitPromise: true,
  });
  assert.equal(settled.exceptionDetails, undefined);
  const scrollPosition = () => nested.locator('main').evaluate(element => Math.round(element.scrollTop));
  const screenshotColors = async (...offsetsFromBottom) => {
    const shot = await run('take_screenshot'); assert.ok(!shot.error, shot.error);
    return nested.evaluate(async ({ data, offsetsFromBottom }) => {
      const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
      return offsetsFromBottom.map(fromBottom => {
        const [x, y] = fromBottom === null ? [Math.round(image.width / 2), Math.round(100 * devicePixelRatio)] : [Math.round(24 * devicePixelRatio), image.height - Math.round(fromBottom * devicePixelRatio)];
        return Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
      });
    }, { data: shot.images[0].data, offsetsFromBottom });
  };
  const [sectionColor, backdropColor, aboveNoticeColor] = await screenshotColors(null, 3, 49);
  assert.deepEqual(sectionColor, [240, 30, 30], 'initial screenshot shows the first section');
  assert.ok(backdropColor.every((channel, i) => Math.abs(channel - sectionColor[i] * .2) <= 2), `black is 80% opaque (${backdropColor})`);
  assert.deepEqual(aboveNoticeColor, sectionColor, 'the backdrop ends at the top edge of the notice');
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
  assert.deepEqual(await screenshotColors(null), [[30, 240, 30]], 'screenshot updates after scrolling without navigation or clicks');
  assert.ok(!(await run('press_key', { key: 'Home' })).error);
  assert.equal(await scrollPosition(), 0);
  const { work: form, workId: formId, result: snapshot } = await moveToWorkWindow(originalForm);
  const field = /uid=(u\d+) [^\n]*"Name"/.exec(snapshot.text)?.[1], button = /uid=(u\d+) button "Greet"/.exec(snapshot.text)?.[1];
  assert.ok(field && button, snapshot.text);
  assert.equal(await form.locator('#name').inputValue(), 'Personal draft', 'an unsaved draft survives the move');
  const typingStarted = Date.now();
  assert.ok(!(await run('fill', { uid: field, value: 'Arara' })).error);
  const typingMs = Date.now() - typingStarted;
  assert.ok(typingMs >= 5 * 25, `typing finished after the 2000 cpm animation (${typingMs} ms)`);
  assert.equal(await form.locator('#name').inputValue(), 'Arara');
  assert.ok(!(await run('click', { uid: button })).error);
  assert.equal(await form.locator('#out').innerText(), 'Hello Arara');
  assert.match((await run('read', { selector: '#out' })).text, /Hello Arara/);
  assert.match((await run('list_console_messages')).text, /clicked/);
  assert.equal((await run('evaluate_script', { function: '() => document.title' })).text, '"Form"');
  assert.equal(await form.locator('arara-cursor').count(), 1);
  assert.equal(await second.locator('arara-cursor').count(), 0);
  assert.equal(await second.locator('#name').inputValue(), '', 'the tab left in the original window receives no input');
  const originalFar = await context.newPage(); await originalFar.goto(`${url}long`);
  const { work: far, workId: farTab, result: farSnapshot } = await moveToWorkWindow(originalFar);
  const farUid = /uid=(u\d+) button "Far away"/.exec(farSnapshot.text)?.[1];
  assert.ok(farUid);
  const scrollStarted = Date.now();
  assert.ok(!(await run('click', { uid: farUid })).error);
  const scrollMs = Date.now() - scrollStarted;
  assert.equal(await far.locator('#far').innerText(), 'Done');
  assert.ok(await far.evaluate(() => scrollY) > 1500, 'scrolled to the button');
  assert.ok(await far.evaluate(() => { const box = document.querySelector('#far').getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }), 'button visible when the click returned');
  assert.ok(scrollMs >= 300, `the click waited for the smooth scroll and the cursor (${scrollMs} ms)`);
  const originalLate = await context.newPage(); await originalLate.goto(`${url}late`);
  const { work: late, result: lateSnapshot } = await moveToWorkWindow(originalLate);
  const lateUid = /uid=(u\d+) [^\n]*"Late field"/.exec(lateSnapshot.text)?.[1];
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
  const originalMany = await context.newPage(); await originalMany.goto(`${url}many`);
  const { work: many, workId: manyTab, result: { text: manySnapshot } } = await moveToWorkWindow(originalMany);
  const manyUid = name => new RegExp(`uid=(u\\d+) button "${name}"`).exec(manySnapshot)?.[1];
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
  await worker.evaluate(id => chrome.tabs.setZoom(id, 2), farTab);
  assert.equal(await worker.evaluate(id => globalThis.AraraTabs.hello(id).then(state => state.zoom), farTab), 2);
  await second.bringToFront();
  const newId = selectedFrom((await run('new_page', { url: `${url}?new` })).text);
  const tabState = id => worker.evaluate(id => chrome.tabs.get(id), id);
  const originalWindow = (await tabState(await idFor(second))).windowId;
  assert.equal((await tabState(newId)).windowId, originalWindow);
  assert.equal((await tabState(newId)).active, false);
  assert.ok(!(await run('fill', { selector: '#name', value: 'Moved tab' })).error);
  const moved = await tabState(newId);
  assert.notEqual(moved.windowId, originalWindow);
  assert.equal(selectedFrom((await run('list_pages')).text), newId);
  const parked = await worker.evaluate(async id => {
    const [result] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => new Promise((resolve, reject) => {
      const deadline = performance.now() + 5000;
      const check = () => {
        const cursor = globalThis.AraraCursor;
        if (cursor.visible && cursor.position.x >= innerWidth - 30 && cursor.position.y >= innerHeight - 30) resolve(true);
        else if (performance.now() > deadline) reject(new Error('Cursor did not park in the bottom-right corner.'));
        else setTimeout(check, 50);
      };
      check();
    }) });
    return result.result;
  }, newId);
  assert.equal(parked, true);
  await worker.evaluate(id => chrome.scripting.executeScript({ target: { tabId: id }, func: () => {
    const originalFrame = globalThis.requestAnimationFrame;
    const originalTimeout = globalThis.setTimeout;
    const hidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    globalThis.requestAnimationFrame = callback => originalFrame(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    globalThis.setTimeout = (callback, ms, ...args) => originalTimeout(callback, document.hidden ? 60000 : ms, ...args);
    globalThis.restoreVisibilityFixture = () => {
      globalThis.requestAnimationFrame = originalFrame;
      globalThis.setTimeout = originalTimeout;
      if (hidden) Object.defineProperty(document, 'hidden', hidden);
      else delete document.hidden;
    };
  } }), newId);
  const hiddenStarted = Date.now();
  const hiddenFill = await run('fill', { selector: '#name', value: 'Hidden tab' });
  assert.ok(!hiddenFill.error, hiddenFill.error);
  assert.ok(Date.now() - hiddenStarted < 5000, 'the hidden tab fills without waiting for frames or throttled page timers');
  const hiddenValue = await worker.evaluate(async id => {
    const [entry] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => {
      globalThis.restoreVisibilityFixture();
      return document.querySelector('#name').value;
    } });
    return entry.result;
  }, newId);
  assert.equal(hiddenValue, 'Hidden tab');
  await run('select_page', { pageId: formId });
  const shot = await run('take_screenshot');
  assert.equal(shot.images?.[0]?.mimeType, 'image/png');
  await run('select_page', { pageId: await idFor(nested) });
  assert.ok(!(await run('take_snapshot', {}, true)).error);
  const { nodeId } = await cursorNode();
  const { node } = await inspector.send('DOM.describeNode', { nodeId, depth: 6, pierce: true });
  const badge = node.shadowRoots[0].children.find(child => child.attributes?.includes('notice'));
  const [open] = badge.children;
  const [logo, label] = open.children;
  assert.ok(logo.attributes.includes('logo') && logo.children.some(child => child.localName === 'svg'), 'Arara logo renders to the left of the notice');
  assert.ok(label.attributes.includes('label'));
  assert.equal(open.localName, 'button');
  await nested.bringToFront();
  assert.ok(!(await run('take_snapshot', {}, true)).error);
  const revealId = `c${sequence}`;
  const { object } = await inspector.send('DOM.resolveNode', { backendNodeId: open.backendNodeId });
  const inspect = async declaration => {
    const { result } = await inspector.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: declaration, returnByValue: true });
    return result.value;
  };
  const state = await inspect(function () {
    this.click();
    const style = getComputedStyle(this);
    const bounds = this.getBoundingClientRect();
    const logoIds = [...this.querySelectorAll('svg [id]')].map(element => element.id);
    const logoReferencesMatch = logoIds.every(id => this.getRootNode().getElementById(id)?.closest('svg'));
    return { padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft], logoReferencesMatch, x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2, shadow: style.textShadow, corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius], disabled: this.disabled };
  }.toString());
  assert.deepEqual(state.padding, ['12px', '16px', '9px', '12px']);
  assert.equal(state.logoReferencesMatch, true, 'the beak gradient resolves to the logo');
  assert.deepEqual(state.corners, ['0px', '10px', '0px', '0px']);
  assert.equal(state.shadow, 'none');
  assert.equal(state.disabled, false);
  assert.deepEqual(reveals, [], 'a synthetic site click cannot reveal the conversation');
  const waitForReveal = async count => {
    const deadline = Date.now() + 3000;
    while (reveals.length < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.deepEqual(reveals, Array(count).fill(revealId));
  };
  await nested.mouse.click(state.x, state.y);
  await waitForReveal(1);
  await inspect(function () { this.focus(); }.toString());
  await nested.keyboard.press('Enter');
  await waitForReveal(2);
  await nested.keyboard.press('Space');
  await waitForReveal(3);
  const rendered = async active => worker.evaluate(async ({ tabId, active }) => {
    const [entry] = await chrome.scripting.executeScript({ target: { tabId }, args: [active], func: active => {
      globalThis.AraraCursor.render({ active, revealId: active ? 'fixture' : undefined });
      return !!document.querySelector('arara-cursor');
    } });
    return entry.result;
  }, { tabId: await idFor(nested), active });
  assert.equal(await rendered(false), true, 'exit keeps the notice mounted during the fade');
  await nested.locator('arara-cursor').waitFor({ state: 'detached' });
  assert.equal(await rendered(true), true);
  const { nodeId: enteringNode } = await inspector.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'arara-cursor' });
  const { node: entered } = await inspector.send('DOM.describeNode', { nodeId: enteringNode, depth: 4, pierce: true });
  const newBadge = entered.shadowRoots[0].children.find(child => child.attributes?.includes('notice'));
  const { object: newObject } = await inspector.send('DOM.resolveNode', { backendNodeId: newBadge.backendNodeId });
  const { result: fade } = await inspector.send('Runtime.callFunctionOn', { objectId: newObject.objectId, functionDeclaration: 'function () { return this.getAnimations()[0]?.effect.getKeyframes().map(frame => Number(frame.opacity)); }', returnByValue: true });
  assert.deepEqual(fade.value, [0, 1], 'enter animates opacity');
  const restarted = await worker.evaluate(async tabId => {
    const [entry] = await chrome.scripting.executeScript({ target: { tabId }, func: () => {
      const banner = document.querySelector('arara-cursor');
      globalThis.AraraCursor.render({ active: false });
      globalThis.AraraCursor.render({ active: true, revealId: 'fixture' });
      return banner === document.querySelector('arara-cursor');
    } });
    return entry.result;
  }, await idFor(nested));
  assert.equal(restarted, true, 'a new action cancels the exit of the same notice');
  await nested.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await rendered(false), false, 'reduced motion removes the notice without waiting');
  await nested.emulateMedia({ reducedMotion: 'no-preference' });
  await inspector.detach();
  const returnPage = await context.newPage();
  await returnPage.goto(url + '?restore');
  const returnId = await idFor(returnPage);
  const origin = await worker.evaluate(id => chrome.tabs.get(id), returnId);
  await context.newPage();
  await moveToWorkWindow(returnPage);
  const beforeReturn = await worker.evaluate(async windowId => {
    const [active] = await chrome.tabs.query({ windowId, active: true });
    return { activeId: active.id, focusedId: (await chrome.windows.getLastFocused()).id };
  }, origin.windowId);
  await worker.evaluate(async ({ tabId, windowId }) => {
    const deadline = Date.now() + 22000;
    while ((await chrome.tabs.get(tabId)).windowId !== windowId) {
      if (Date.now() > deadline) throw new Error('The idle tab did not return to its origin.');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }, { tabId: returnId, windowId: origin.windowId });
  const restored = await worker.evaluate(id => chrome.tabs.get(id), returnId);
  assert.equal(restored.index, origin.index);
  assert.equal(restored.active, false);
  assert.equal((await worker.evaluate(id => chrome.tabs.get(id), beforeReturn.activeId)).active, true);
  assert.equal(await worker.evaluate(async () => (await chrome.windows.getLastFocused()).id), beforeReturn.focusedId);
  console.log('Idle tab returned to its original index without stealing focus: PASS');
  const viewport = await context.newPage();
  await viewport.goto(url + '?viewport');
  const pageId = await idFor(viewport);
  const tabs = JSON.parse((await run('list_pages', { format: 'tabs' }, false, 'touch', false)).text);
  assert.ok(tabs.some(tab => tab.id === pageId && !tab.closable && tab.title === 'Form'));
  const control = async (op, args = {}) => {
    const result = await run('view_page', { pageId, op, ...args }, false, 'touch', false);
    assert.ok(!result.error, result.error);
    return result;
  };
  const frame = async () => {
    const response = await control('frame');
    assert.equal(response.images[0].mimeType, 'image/jpeg');
    assert.ok(response.images[0].data.startsWith('/9j/'));
    const state = JSON.parse(response.text);
    assert.equal(state.id, pageId);
    return state;
  };
  const tap = async selector => {
    const point = await viewport.locator(selector).evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { x: (rect.left + rect.width / 2) / innerWidth, y: (rect.top + rect.height / 2) / innerHeight };
    });
    await control('tap', { ...point, frame: (await frame()).frame });
  };
  await tap('#name');
  const fieldFrame = await frame();
  assert.equal(fieldFrame.editable, true);
  const name = viewport.locator('#name');
  await name.evaluate(field => { field.type = 'password'; });
  const password = await frame();
  assert.equal(password.password, true);
  await name.evaluate(field => { field.type = 'text'; });
  const changedField = await run('view_page', { op: 'fill', pageId, frame: password.frame, text: 'fixture' }, false, 'touch', false);
  assert.ok(changedField.error);
  assert.equal(await name.inputValue(), '');
  await control('fill', { frame: (await frame()).frame, text: 'Mobile' });
  await tap('#go');
  assert.equal(await viewport.locator('#out').textContent(), 'Hello Mobile');
  const stale = (await frame()).frame;
  await control('navigate', { frame: stale, url: url + 'nested' });
  const oldNavigation = await run('view_page', { op: 'back', pageId, frame: stale }, false, 'touch', false);
  assert.ok(oldNavigation.error);
  assert.equal(viewport.url(), url + 'nested');
  const oldTap = await run('view_page', { op: 'tap', pageId, x: 0.5, y: 0.5, frame: stale }, false, 'touch', false);
  assert.ok(oldTap.error);
  await control('scroll', { x: 0.5, y: 0.5, delta: 0.8, frame: (await frame()).frame });
  assert.ok(await viewport.locator('main').evaluate(element => element.scrollTop > 0));
  await control('back', { frame: (await frame()).frame });
  assert.equal(viewport.url(), url + '?viewport');
  await control('forward', { frame: (await frame()).frame });
  assert.equal(viewport.url(), url + 'nested');
  const opened = JSON.parse((await control('open', { url: url + '?created' })).text);
  const untouched = async (op, extra = {}, succeeds = true) => {
    const { frame } = JSON.parse((await control('frame', { pageId: opened.id })).text);
    const result = await run('view_page', { op, pageId: opened.id, frame, ...extra }, false, 'touch', false);
    assert.equal(!result.error, succeeds, result.error);
    return worker.evaluate(async id => (await chrome.tabs.get(id)).url, opened.id);
  };
  await untouched('navigate', { url: url + 'nested' });
  assert.equal(await untouched('back'), url + '?created', 'back works on a page without user activation');
  assert.equal(await untouched('back', {}, false), url + '?created');
  assert.equal(await untouched('forward'), url + 'nested');
  await control('close', { pageId: opened.id });
  assert.equal(await worker.evaluate(async id => (await chrome.tabs.query({})).some(tab => tab.id === id), opened.id), false);
  console.log('Touch viewport, history, nested scroll, stale page guard and tab ownership: PASS');
  console.log(`Agent in separate background windows (snapshot, fill, click, read, console, script, screenshot, nested viewport scroll, PageUp/PageDown/Home/End, screenshot pixels after scroll, cursor limited to work tabs, idle cursor parks, user drafts preserved, smooth scroll before click, fill waits 500 ms after focus with smooth scroll, several clicks one by one with scroll, script clicks through the cursor, read with smooth scroll and cursor chase, zoom-aware size, notice design, animation, click and keyboard): PASS (Chromium ${context.browser()?.version() ?? ''})`);
} finally {
  await context.close(); site.closeAllConnections(); ide.closeAllConnections(); site.close(); ide.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
