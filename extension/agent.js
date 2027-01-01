(() => {
  if (globalThis.AraraPageAgent && globalThis.__araraRuntime === chrome.runtime?.id) return;
  const { find, snapshot, read, pointIn, reveal, aimAt, describe, quiet } = globalThis.AraraDom;
  const input = globalThis.AraraInput;
  const logs = { console: [], network: [] };
  document.addEventListener('arara-page-log', event => {
    try {
      const entry = JSON.parse(event.detail), list = logs[entry.kind];
      if (!list) return;
      list.push({ id: list.length + 1, ...entry });
      if (list.length > 500) list.shift();
    } catch {}
  });
  const listing = kind => logs[kind].map(e => kind === 'console' ? `#${e.id} [${e.level}] ${e.text.slice(0, 300)}` : `#${e.id} ${e.method} ${e.status} ${e.url}`).join('\n') || `No ${kind} entries.`;
  const entry = (kind, id) => { const e = logs[kind].find(x => x.id === Number(id)); if (!e) throw new Error(`Entry ${id} not found.`); return JSON.stringify(e, null, 2); };
  const required = (element, action) => element ?? (() => { throw new Error(`${action} needs uid or selector.`); })();
  const cursor = globalThis.AraraCursor;
  let reading = 0;
  const MAX_CLICKS = 40;
  async function approach(element) {
    reading++;
    const aim = aimAt(element);
    const { moving, settled } = reveal(element);
    if (moving && cursor) await cursor.chase(aim, settled, 0);
    else await settled;
    return aim;
  }
  async function cursorAt(item, action) {
    const deadline = performance.now() + 1800;
    const resolve = () => item.uid || !item.selector ? required(find(item), action) : document.querySelector(item.selector);
    const available = target => target?.isConnected && input.enabled(target) && (action !== 'fill' || !target.readOnly);
    const hit = (target, point) => target.contains(document.elementFromPoint(point.x, point.y));
    do {
      const target = resolve();
      if (available(target)) {
        const aim = await approach(target);
        const at = aim();
        await cursor?.moveTo(at.x, at.y);
        if (target === resolve() && available(target) && hit(target, at)) {
          if (action === 'click') await cursor?.press();
          if (target === resolve() && available(target) && hit(target, at)) return { target, ...at };
        }
      }
      await input.delay(50, true);
    } while (performance.now() < deadline);
    throw new Error('Target is not ready or is covered. Call take_snapshot again.');
  }
  const visibleText = element => {
    const box = element.getBoundingClientRect();
    if (box.width < 8 || box.height < 6 || box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth || cursor?.owns(element)) return null;
    const own = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 2);
    return own ? box : null;
  };
  async function follow(root) {
    const run = ++reading, scope = root ?? document.body;
    const boxes = [];
    for (const element of scope.querySelectorAll('h1,h2,h3,h4,h5,p,li,td,th,dt,dd,label,a,button,span,div')) {
      const box = visibleText(element);
      if (box) boxes.push(box);
      if (boxes.length > 200) break;
    }
    if (!boxes.length && root) { const box = root.getBoundingClientRect(); if (box.width && box.height) boxes.push(box); }
    boxes.sort((a, b) => a.top - b.top || a.left - b.left);
    const picks = boxes.length <= 6 ? boxes : Array.from({ length: 6 }, (_, i) => boxes[Math.round(i * (boxes.length - 1) / 5)]);
    const end = performance.now() + 2600;
    for (const box of picks) {
      if (run !== reading || performance.now() > end) return;
      const y = box.top + Math.min(box.height / 2, 12);
      await cursor?.moveTo(box.left + 6, y, 1.6);
      if (run !== reading) return;
      await cursor?.moveTo(Math.min(box.right - 6, box.left + 6 + Math.min(box.width, 420)), y, 2.2);
    }
  }
  const clickTargets = args => {
    const list = Array.isArray(args.uids) ? args.uids.map(uid => ({ uid })) : Array.isArray(args.elements) ? args.elements : null;
    return list ?? [args];
  };
  async function clickAll(args) {
    const targets = clickTargets(args), total = targets.length, count = args.dblClick ? 2 : 1;
    if (!total) throw new Error('click needs uid, selector, uids or elements.');
    let done = 0, last = null;
    try {
      for (const item of targets.slice(0, MAX_CLICKS)) {
        let point;
        try { point = await cursorAt(item, 'click'); }
        catch (error) { throw new Error(done ? `Clicked ${done} of ${total}. ${error.message}` : error.message); }
        const { target, x, y } = point;
        const anchor = target.closest?.('a[href]');
        const link = anchor && !anchor.hasAttribute('download') && /^https?:/.test(anchor.protocol);
        if (link && total > 1) throw new Error('Use a separate click step for navigation.');
        input.click(target, x, y, count);
        if (link) {
          const destination = anchor.target || document.querySelector('base[target]')?.target;
          if (destination && !['_self', '_parent', '_top'].includes(destination.toLowerCase())) throw new Error('Link targets another tab. Check list_pages before continuing.');
          return { navigation: true };
        }
        done++; last = target;
      }
    } finally { if (args.marked) for (const node of document.querySelectorAll('[data-arara-click]')) node.removeAttribute('data-arara-click'); }
    const rest = total - done;
    return { last, text: total === 1 ? '' : rest ? `Clicked ${done} of ${total}; call click again for the remaining ${rest}.` : `Clicked ${done} elements, one by one.` };
  }
  let viewport;
  async function interact(args) {
    const { op } = args;
    const bounds = () => JSON.stringify([location.href, innerWidth, innerHeight, scrollX, scrollY]);
    const field = document.activeElement;
    const editable = field && !field.readOnly && input.typable(field) && input.enabled(field);
    if (op === 'frame') {
      const frame = crypto.getRandomValues(new Uint32Array(4)).join('-');
      viewport = { frame, bounds: bounds(), field, fieldType: field?.type };
      return { frame, editable: !!editable, password: !!editable && field.type === 'password' };
    }
    const current = viewport;
    viewport = undefined;
    if (!current || current.frame !== args.frame || current.bounds !== bounds() || document.hidden) throw new Error('The viewport changed.');
    if (op === 'verify') return '';
    if (op === 'fill' || op === 'key') {
      if (current.field !== field || current.fieldType !== field?.type) throw new Error('Focus changed.');
      if (op === 'fill' && editable && typeof args.text === 'string' && args.text.length <= 2048) await input.fill(field, args.text);
      else if (op === 'key' && ['Enter', 'Escape', 'PageUp', 'PageDown'].includes(args.key)) await input.key(args.key);
      else throw new Error('Invalid input.');
      return '';
    }
    if (![args.x, args.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) throw new Error('Invalid point.');
    const x = Math.min(innerWidth - 1, args.x * innerWidth), y = Math.min(innerHeight - 1, args.y * innerHeight);
    const hit = () => document.elementFromPoint(x, y);
    const target = hit();
    if (!target || cursor?.owns(target)) throw new Error('Point is unavailable.');
    if (op === 'scroll' && Number.isFinite(args.delta) && args.delta && Math.abs(args.delta) <= 3) {
      await input.scroll(target, { direction: args.delta < 0 ? 'up' : 'down', amount: Math.max(1, Math.abs(args.delta) * innerHeight) });
      return '';
    }
    const button = target.closest('a[href],button,input,textarea,select,[role="button"]') ?? target;
    if (op !== 'tap' || !input.enabled(button) || typeof button.click !== 'function' || button.type === 'file') throw new Error('Point is not interactive.');
    await cursor?.moveTo(x, y);
    await cursor?.press();
    if (document.hidden || target !== hit() || !target.isConnected || current.bounds !== bounds()) throw new Error('Point changed.');
    button.focus({ preventScroll: true });
    input.click(button, x, y);
    if (button.matches('a[href]') && /^https?:$/.test(button.protocol) && !button.download && (!button.target || button.target === '_self')) return { navigation: true };
    return '';
  }
  async function run(action, args = {}) {
    if (action === 'viewport') return interact(args);
    if (action === 'click') {
      const { last, text, navigation } = await clickAll(args);
      if (navigation) return { navigation };
      if (args.settle !== false) await quiet();
      return `click done.${text ? ` ${text}` : ''} ${describe(last)}\nurl: ${location.href}\ntitle: ${document.title}`;
    }
    let element = ['wait_for', 'hover', 'fill', 'fill_form'].includes(action) ? null : find(args);
    switch (action) {
      case 'read': { if (element) await approach(element); void follow(element); return read(element); }
      case 'take_snapshot': { if (element) await approach(element); void follow(element); return snapshot(element ?? document.body); }
      case 'drag': {
        const target = required(element, action);
        const points = args.points;
        if (!Array.isArray(points) || points.length < 2 || points.length > 512 ||
            points.some(p => !p || ![p.x, p.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1))) {
          throw new Error('drag requires 2 to 512 normalized points.');
        }
        await approach(target);
        const box = target.getBoundingClientRect();
        const path = points.map(({ x, y }) => ({
          clientX: box.left + x * (box.width - 1), clientY: box.top + y * (box.height - 1)
        }));
        const hit = point => document.elementFromPoint(point.clientX, point.clientY);
        if (box.width < 1 || box.height < 1 || path.some(point => !target.contains(hit(point)))) {
          throw new Error('Drag points must be visible on the target.');
        }
        let point = path[0];
        await cursor?.moveTo(point.clientX, point.clientY);
        const send = phase => {
          const node = hit(point) ?? target;
          const buttons = phase === 'up' ? 0 : 1;
          const options = { ...point, bubbles: true, cancelable: true, composed: true, buttons, button: 0 };
          node.dispatchEvent(new PointerEvent('pointer' + phase, {
            ...options, button: phase === 'move' ? -1 : 0, pointerId: 1, pointerType: 'mouse',
            isPrimary: true, pressure: buttons ? 0.5 : 0
          }));
          node.dispatchEvent(new MouseEvent('mouse' + phase, options));
        };
        try {
          send('down');
          for (const next of path.slice(1)) {
            point = next;
            send('move');
          }
        } finally {
          send('up');
        }
        await cursor?.moveTo(point.clientX, point.clientY);
        break;
      }
      case 'hover': { const point = await cursorAt(args, action); element = point.target; input.hover(element, point.x, point.y); break; }
      case 'fill': { element = (await cursorAt(args, action)).target; await input.fill(element, String(args.value ?? '')); break; }
      case 'fill_form': {
        const items = Array.isArray(args.elements) ? args.elements : [];
        const step = input.typingStep(items.reduce((sum, item) => sum + String(item.value ?? '').length, 0));
        for (const [index, item] of items.entries()) {
          try {
            const { target } = await cursorAt(item, 'fill');
            await input.fill(target, String(item.value ?? ''), step);
          } catch (error) { throw new Error(`Filled ${index} of ${items.length}. ${error.message}`); }
        }
        break;
      }
      case 'press_key': reading++; await input.key(args.key ?? 'Enter', element ?? undefined); break;
      case 'type_text': reading++; await input.type(args.text ?? ''); if (args.submitKey) await input.key(args.submitKey); break;
      case 'scroll': reading++; await input.scroll(element, args); break;
      case 'wait_for': await input.waitFor(args); return 'wait_for done.';
      case 'list_console_messages': return listing('console');
      case 'get_console_message': return entry('console', args.msgid ?? args.id);
      case 'list_network_requests': return listing('network');
      case 'get_network_request': return entry('network', args.reqid ?? args.id);
      default: throw new Error(`Unsupported action ${action}.`);
    }
    if (args.settle !== false) await quiet();
    return `${action} done.${element ? ` ${describe(element)}` : ''}\nurl: ${location.href}\ntitle: ${document.title}`;
  }
  let receivedCursorState = false;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.tab) return;
    if (message?.type === 'agentCursorState') { receivedCursorState = true; cursor?.render(message.state); return; }
    if (message?.type !== 'agentRun') return;
    run(message.action, message.args).then(text => reply({ text }), error => reply({ error: error.message }));
    return true;
  });
  chrome.runtime.sendMessage({ type: 'agentHello' }).then(state => { if (!receivedCursorState) cursor?.render(state); }).catch(() => {});
  globalThis.AraraPageAgent = { run };
  globalThis.__araraAgent = true;
  globalThis.__araraRuntime = chrome.runtime?.id;
})();
