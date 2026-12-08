(() => {
  if (globalThis.AraraAgent) return;
  const tabs = globalThis.AraraTabs;
  const PAGE_ACTIONS = new Set(['read', 'take_snapshot', 'click', 'hover', 'fill', 'fill_form', 'press_key', 'type_text', 'scroll', 'wait_for', 'list_console_messages', 'get_console_message', 'list_network_requests', 'get_network_request']);
  const HANDLERS = {
    list_pages: (_args, client) => tabs.listPages(client),
    navigate_page: (args, client) => tabs.navigate(args, client),
    new_page: (args, client) => tabs.newPage(args, client),
    select_page: (args, client) => tabs.selectPage(args, client),
    close_page: (args, client) => tabs.closePage(args, client),
    take_screenshot: (_args, client) => tabs.screenshot(client),
    evaluate_script: (args, client) => tabs.evaluate(args, client),
    set_device: (args, client) => tabs.device(args, client),
    export_session: args => tabs.exportSession(args),
  };
  async function execute(command) {
    const action = String(command?.action ?? ''), args = command?.args && typeof command.args === 'object' ? command.args : {};
    const client = typeof command?.client === 'string' ? command.client : undefined;
    try {
      const output = PAGE_ACTIONS.has(action) ? await tabs.inPage(action, args, client) : HANDLERS[action] ? await HANDLERS[action](args, client) : (() => { throw new Error(`Unknown action ${action}.`); })();
      return typeof output === 'string' ? { text: output } : output;
    } catch (error) { return { error: error.message }; }
  }
  let running = 0, idle;
  async function handle(command, report, refusal) {
    running++;
    clearTimeout(idle);
    try { await report(command.id, refusal ? { error: refusal } : await execute(command)); }
    catch {}
    finally {
      if (--running === 0) idle = setTimeout(() => void tabs.setCursor({ active: false }), 15000);
    }
  }
  globalThis.AraraAgent = { execute, handle, PAGE_ACTIONS, HANDLERS, get busy() { return running > 0; } };
})();
