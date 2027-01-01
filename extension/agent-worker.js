(() => {
  if (globalThis.AraraAgent) return;
  const tabs = globalThis.AraraTabs;
  const PASSIVE_ACTIONS = new Set(['wait_for', 'list_console_messages', 'get_console_message', 'list_network_requests', 'get_network_request']);
  const PAGE_ACTIONS = new Set(['read', 'take_snapshot', 'click', 'drag', 'hover', 'fill', 'fill_form', 'press_key', 'type_text', 'scroll', ...PASSIVE_ACTIONS]);
  const inTab = run => (args, options) => tabs.workTab(options, tab => run(tab, args));
  const HANDLERS = {
    list_pages: (args, { client }) => tabs.listPages(client, args.format),
    view_page: tabs.viewPage,
    navigate_page: tabs.navigate,
    new_page: tabs.newPage,
    select_page: (args, { client }) => tabs.selectPage(args, client),
    close_page: (args, { client }) => tabs.closePage(args, client),
    take_screenshot: inTab(tabs.screenshot),
    evaluate_script: inTab(tabs.evaluate),
    set_device: inTab(tabs.device),
    export_session: args => tabs.exportSession(args),
  };
  async function execute(command) {
    const action = String(command?.action ?? ''), args = command?.args && typeof command.args === 'object' ? command.args : {};
    const client = typeof command?.client === 'string' ? command.client : undefined;
    const options = { client, passive: PASSIVE_ACTIONS.has(action), revealId: command.reveal === true ? command.id : undefined, separateWindow: command.separateWindow === true };
    try {
      const output = PAGE_ACTIONS.has(action) ? await tabs.inPage(action, args, options) : HANDLERS[action] ? await HANDLERS[action](args, options) : (() => { throw new Error(`Unknown action ${action}.`); })();
      return typeof output === 'string' ? { text: output } : output;
    } catch (error) { return { error: error.message }; }
  }
  let running = 0, idle;
  function scheduleIdle() {
    clearTimeout(idle);
    if (!running) idle = setTimeout(() => void tabs.setCursor({ active: false }), globalThis.AraraFocus.IDLE_MS);
  }
  function keepAlive(client) {
    if (globalThis.AraraFocus.keepAlive(client)) scheduleIdle();
  }
  async function handle(command, report, refusal) {
    running++;
    clearTimeout(idle);
    try { await report(command.id, refusal ? { error: refusal } : await execute(command)); }
    catch {}
    finally {
      running--;
      scheduleIdle();
    }
  }
  globalThis.AraraAgent = { execute, handle, finish: globalThis.AraraFocus.finish, keepAlive, PAGE_ACTIONS, HANDLERS, get busy() { return running > 0; } };
})();
