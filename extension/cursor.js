(() => {
  if (globalThis.AraraCursor && globalThis.__araraRuntime === chrome.runtime?.id) return;
  for (const stale of document.querySelectorAll('arara-cursor, arara-cursor-status')) stale.remove();
  const SIZE = 22, TIP = { x: SIZE * 4 / 24, y: SIZE * 2 / 24 };
  let host, pointer, badge, button, label, revealId, shown = false, fade, frame = 0, motion, finish, advance, externalClock = false, scale = 1, pos = { x: 48, y: 48 }, target = { ...pos };
  const PARK_INSET = 24, PARK_DELAY = 1200;
  let lastLanding = -Infinity, rapid = false;
  let announcementHost, announcement, announcementTimer, parkTimer, movement = 0, parked = true, active = false;
  const ARROW = `<svg width="${SIZE}" height="${SIZE}" viewBox="0 0 24 24"><path d="M4 2l15 9-7 1.6L8.6 20z" fill="#fff" stroke="#000" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
  const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const still = () => !externalClock && document.hidden || reducedMotion();
  const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  const pageZoom = () => Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const sizeFor = (browserZoom = 1) => 1 / (Number(browserZoom) > 0 ? Number(browserZoom) : 1);
  function mount(logo) {
    if (host?.isConnected) return;
    host = document.createElement('arara-cursor');
    const root = host.attachShadow({ mode: 'closed' });
    const notice = externalClock ? '' : `<div id="notice"><button id="open" type="button"><span id="logo" aria-hidden="true">${logo ?? ''}</span><span id="label"></span></button></div>`;
    root.innerHTML = `<style>
      :host{all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647}
      #p{position:fixed;left:0;top:0;width:${SIZE}px;height:${SIZE}px;will-change:transform;transform-origin:${TIP.x}px ${TIP.y}px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.4))}
      #p svg{display:block;transform-origin:${TIP.x}px ${TIP.y}px}
      @media(prefers-reduced-motion:no-preference){#p svg{transition:transform .12s ease-out}#p.click svg{transform:scale(.8)}}
      #notice{position:fixed;left:0;bottom:0;max-width:calc(100% - 28px);transform-origin:0 100%}
      #open{appearance:none;display:flex;align-items:center;gap:8px;box-sizing:border-box;max-width:100%;padding:12px 16px 9px 12px;border:0;border-radius:0 10px 0 0;background:rgb(0 0 0 / .8);color:#fff;font:600 14px/1.4 system-ui,sans-serif;text-align:start;overflow-wrap:anywhere}
      #open:enabled{cursor:pointer;pointer-events:auto}
      #open:focus-visible{outline:2px solid currentColor;outline-offset:-3px}
      #logo{flex:none;width:26px;height:26px}
      #logo:empty{display:none}
      #logo svg{display:block;width:100%;height:100%}
    </style>${notice}<div id="p" aria-hidden="true">${ARROW}</div>`;
    pointer = root.getElementById('p'); badge = root.getElementById('notice');
    button = root.getElementById('open'); label = root.getElementById('label');
    button?.addEventListener('click', event => {
      if (!event.isTrusted || !shown || !revealId) return;
      event.stopPropagation();
      const id = revealId;
      void chrome.runtime.sendMessage({ type: 'agentReveal', id }).then(reply => {
        if (reply?.ok === false && shown && revealId === id) { button.disabled = true; button.title = ''; }
      }).catch(() => {});
    });
    document.documentElement.append(host);
    resize();
  }
  function announceActivity(nextActive) {
    const i18n = globalThis.chrome?.i18n;
    if (!i18n?.getMessage || nextActive === active) return;
    active = nextActive;
    if (!announcementHost?.isConnected) {
      announcementHost = document.createElement('arara-cursor-status');
      announcementHost.lang = i18n.getMessage('uiLanguage');
      const root = announcementHost.attachShadow({ mode: 'closed' });
      root.innerHTML = '<style>:host{all:initial;position:fixed;inset-block-start:0;inset-inline-start:0;pointer-events:none}#announcement{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}</style><span id="announcement" role="status" aria-live="polite" aria-atomic="true"></span>';
      announcement = root.getElementById('announcement');
      (document.body ?? document.documentElement).append(announcementHost);
    }
    clearTimeout(announcementTimer);
    const text = i18n.getMessage(nextActive ? 'agentWorking' : 'agentFinished');
    announcementTimer = setTimeout(() => {
      announcement.textContent = text;
    }, 50);
  }
  function resize(browserZoom) {
    if (browserZoom !== undefined) scale = sizeFor(browserZoom);
    if (!host) return;
    host.style.zoom = String(1 / pageZoom());
    if (badge) badge.style.transform = `scale(${scale})`;
    if (parked && !externalClock) park();
    else place(pos);
  }
  function park() {
    if (!host?.isConnected) return;
    parked = true;
    const inset = PARK_INSET * scale;
    return travel(innerWidth - inset, innerHeight - inset);
  }
  function schedulePark(run) {
    if (run !== movement || externalClock) return;
    clearTimeout(parkTimer);
    if (host?.isConnected) parkTimer = setTimeout(park, PARK_DELAY);
  }
  function place(at) {
    pos = externalClock ? at : { x: Math.max(TIP.x, Math.min(innerWidth - SIZE * scale, at.x)), y: Math.max(TIP.y, Math.min(innerHeight - SIZE * scale, at.y)) };
    if (pointer) pointer.style.transform = `translate(${pos.x - TIP.x}px, ${pos.y - TIP.y}px) scale(${scale})`;
  }
  function curve(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y, dist = Math.hypot(dx, dy) || 1;
    const nx = -dy / dist, ny = dx / dist, bend = (Math.random() < 0.5 ? -1 : 1) * Math.min(160, dist * (0.15 + Math.random() * 0.2));
    const c1 = { x: from.x + dx * 0.3 + nx * bend, y: from.y + dy * 0.3 + ny * bend };
    const c2 = { x: from.x + dx * 0.75 + nx * bend * 0.4, y: from.y + dy * 0.75 + ny * bend * 0.4 };
    return t => { const u = 1 - t; return { x: u ** 3 * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t ** 3 * to.x, y: u ** 3 * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t ** 3 * to.y }; };
  }
  const durationFor = (from, to) => Math.min(750, Math.max(220, Math.hypot(to.x - from.x, to.y - from.y) * 0.9));
  function stop() {
    cancelAnimationFrame(frame); motion = undefined; advance = undefined;
    const pending = finish; finish = undefined; pending?.();
  }
  function animate(step, onHidden) {
    stop();
    return new Promise(resolve => {
      const hidden = () => {
        if (!document.hidden) return;
        onHidden?.();
        stop();
      };
      const end = () => {
        document.removeEventListener?.('visibilitychange', hidden);
        if (finish === end) { finish = undefined; motion = undefined; }
        resolve();
      };
      finish = end;
      const tick = now => { if (finish !== end) return; if (step(now)) { advance = undefined; end(); } else if (!externalClock) frame = requestAnimationFrame(tick); };
      if (externalClock) advance = tick;
      else {
        document.addEventListener?.('visibilitychange', hidden);
        frame = requestAnimationFrame(tick);
      }
    });
  }
  function moveTo(x, y, speed = 1, maxMs = 0) {
    if (!shown || !host?.isConnected) return Promise.resolve();
    const run = ++movement;
    clearTimeout(parkTimer);
    parked = false;
    rapid = Date.now() - lastLanding < PARK_DELAY;
    return travel(x, y, rapid ? Math.max(2, speed) : speed, maxMs).then(() => {
      if (run === movement) lastLanding = Date.now();
      schedulePark(run);
    });
  }
  function travel(x, y, speed = 1, maxMs = 0) {
    const to = { x: Math.round(x), y: Math.round(y) };
    if (to.x === target.x && to.y === target.y && motion) return motion;
    target = to;
    if (still() || Math.hypot(to.x - pos.x, to.y - pos.y) < 2) { stop(); place(to); return Promise.resolve(); }
    const from = { ...pos }, path = curve(from, to), natural = durationFor(from, to) / speed, total = maxMs > 0 ? Math.min(natural, maxMs) : natural, start = performance.now();
    return (motion = animate(now => { const t = Math.min(1, (now - start) / total); place(path(ease(t))); return t >= 1; }, () => place(to)));
  }
  function chase(aim, until, delay = 0) {
    if (!shown || !host?.isConnected) return until;
    const run = ++movement;
    clearTimeout(parkTimer);
    parked = false;
    let done = false;
    void until.then(() => { done = true; });
    if (still()) { stop(); return until.then(() => schedulePark(run)); }
    const start = performance.now();
    let last = start;
    return animate(now => {
      const dt = Math.min(64, now - last) / 1000; last = now;
      const at = now - start >= delay ? aim() : null;
      if (at) { const k = 1 - Math.exp(-dt * 6); place({ x: pos.x + (at.x - pos.x) * k, y: pos.y + (at.y - pos.y) * k }); target = { ...pos }; }
      return done;
    }).then(() => until).then(() => schedulePark(run));
  }
  function animateNotice(entering) {
    const current = fade && badge ? getComputedStyle(badge) : undefined;
    const from = current ? { opacity: current.opacity, translate: current.translate }
      : entering ? { opacity: 0, translate: '0 7px' } : { opacity: 1, translate: '0 0' };
    fade?.cancel();
    fade = reducedMotion() || (!entering && document.hidden) ? undefined : badge?.animate([from, entering ? { opacity: 1, translate: '0 0' }
      : { opacity: 0, translate: '0 7px' }], { duration: entering ? 220 : 180, easing: entering ? 'ease-out' : 'ease-in', fill: 'both' });
    return fade;
  }
  function render(next) {
    announceActivity(next?.active === true);
    if (!next?.active) {
      if (!shown) return;
      shown = false;
      lastLanding = -Infinity;
      rapid = false;
      revealId = undefined;
      if (button) button.disabled = true;
      pointer.style.visibility = 'hidden';
      movement++;
      clearTimeout(parkTimer);
      stop();
      const remove = () => { if (!shown) { host?.remove(); host = undefined; fade = undefined; } };
      const exit = animateNotice(false);
      if (exit) void exit.finished.then(() => { if (fade === exit) remove(); }, () => {});
      else remove();
      return;
    }
    const entering = !shown || !host?.isConnected;
    const outside = next.externalClock === true;
    if (outside !== externalClock && host) {
      fade?.cancel();
      fade = undefined;
      host.remove();
      host = undefined;
    }
    externalClock = outside;
    shown = true;
    revealId = next.revealId;
    if (!host?.isConnected) {
      parked = false;
      mount(next.logo);
      resize(next.zoom ?? 1);
      if (!externalClock) {
        parked = true;
        const inset = PARK_INSET * scale;
        place({ x: innerWidth - inset, y: innerHeight - inset });
      }
    } else resize(next.zoom ?? 1);
    pointer.style.visibility = '';
    if (button) {
      button.disabled = !revealId;
      button.title = revealId ? chrome.i18n.getMessage('agentReveal') : '';
    }
    if (label) label.textContent = globalThis.chrome?.i18n?.getMessage('agentWorking') ?? '';
    if (entering) animateNotice(true);
  }
  async function press() {
    if (!shown || !host?.isConnected || reducedMotion()) return;
    const pressed = pointer;
    const duration = rapid ? 60 : 140;
    pressed.classList.add('click');
    if (!externalClock && globalThis.AraraInput) await globalThis.AraraInput.delay(duration);
    else await new Promise(resolve => setTimeout(resolve, duration));
    pressed.classList.remove('click');
  }
  globalThis.addEventListener?.('resize', () => resize());
  globalThis.AraraCursor = { render, moveTo, chase, press, tick: () => advance?.(performance.now()), durationFor, sizeFor, SIZE, get visible() { return shown && !!host?.isConnected; }, get position() { return { ...pos }; }, owns: element => Boolean(element && (element === announcementHost || host?.contains(element))) };
})();
