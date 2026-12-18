const message = (key, value) => chrome.i18n.getMessage(key, value);
document.documentElement.lang = message('uiLanguage');
for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = message(element.dataset.i18n);
const q = id => document.getElementById(id);
const action = type => chrome.runtime.sendMessage({ type });
const freshness = 20000;
let connectionStatus, ready = false, statusRevision = 0, expiry;

function setText(id, key, value) {
  const text = key ? message(key, value) : '';
  if (q(id).textContent !== text) q(id).textContent = text;
}

function connected() {
  return Boolean(connectionStatus?.ok && Date.now() - connectionStatus.time < freshness);
}

function idesText(count) {
  const formatted = new Intl.NumberFormat(message('uiLanguage')).format(count);
  return message(new Intl.PluralRules(message('uiLanguage')).select(count) === 'one' ? 'idesOne' : 'idesOther', formatted);
}

function renderConnection() {
  clearTimeout(expiry);
  const state = !ready ? 'checking' : connected() ? 'connected' : 'searching';
  setText('connection', { checking: 'checkingConnection', connected: 'statusConnected', searching: 'statusSearching' }[state]);
  setText('detail', state === 'connected' ? 'detailConnected' : 'detailSearching');
  q('connection').dataset.state = state;
  q('logo').dataset.state = state;
  const ides = state === 'connected' && Number.isInteger(connectionStatus.ides) && connectionStatus.ides > 0 ? idesText(connectionStatus.ides) : '';
  if (q('ides').textContent !== ides) q('ides').textContent = ides;
  q('ides').hidden = !ides;
  if (state === 'connected') expiry = setTimeout(renderConnection, Math.max(1, freshness - (Date.now() - connectionStatus.time)));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session' || !changes.connectionStatus) return;
  statusRevision++;
  connectionStatus = changes.connectionStatus.newValue;
  ready = true;
  renderConnection();
});

renderConnection();
void chrome.storage.session.get('connectionStatus').then(session => {
  if (!statusRevision) connectionStatus = session.connectionStatus;
}, () => {}).finally(() => {
  ready = ready || Boolean(connectionStatus);
  renderConnection();
  void action('wake').then(() => { ready = true; renderConnection(); }, () => { ready = true; renderConnection(); });
});

const current = chrome.runtime.getManifest().version;
const firefox = /Firefox\//.test(navigator.userAgent);
const updateUri = `arara-code://arara.arara-ai/browser/update?browser=${firefox ? 'firefox' : 'chromium'}`;
let updateAvailable = false, releaseRevision = 0;

function renderUpdate({ update, failed, checked = true } = {}) {
  const available = Boolean(update);
  if (available !== updateAvailable) setText('update-result');
  const button = q('update');
  const focusOnVersion = !available && document.activeElement === button;
  updateAvailable = available;
  const version = q('version');
  version.title = failed && !update ? chrome.i18n.getMessage('updateFailed', current) : '';
  const status = q('update-status');
  status.hidden = !checked || Boolean(update || failed);
  setText('update-status', 'updateCurrent');
  button.hidden = !available;
  if (focusOnVersion) version.focus();
}

async function openUpdateInArara() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) await chrome.tabs.create({ url: updateUri });
  else await chrome.tabs.update(tab.id, { url: updateUri });
}

q('update').onclick = async () => {
  const button = q('update');
  if (button.disabled || !updateAvailable) return;
  const wasFocused = document.activeElement === button;
  button.disabled = true;
  setText('update-result', 'updateOpening');
  try {
    await openUpdateInArara();
    if (updateAvailable) setText('update-result', 'updateOpened');
  } catch {
    if (updateAvailable) setText('update-result', 'updateOpenFailed');
  } finally {
    button.disabled = false;
    if (wasFocused && document.activeElement === document.body) q(updateAvailable ? 'update' : 'version').focus();
  }
};

setText('version', 'installedVersion', current);
renderUpdate({ checked: false });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.releaseCheck) return;
  releaseRevision++;
  const release = changes.releaseCheck.newValue;
  renderUpdate(release?.current === current ? release : { checked: false });
});
void chrome.storage.local.get('releaseCheck').then(({ releaseCheck }) => {
  if (!releaseRevision && releaseCheck?.current === current) renderUpdate(releaseCheck);
}, () => {});
void action('releaseCheck').then(result => {
  if (!releaseRevision++) renderUpdate(result ?? { failed: true });
}, () => {
  if (!releaseRevision++) renderUpdate({ failed: true });
});

const allSites = { origins: ['<all_urls>'] };
let siteAccess = 'sitesChecking', permissionRevision = 0, requesting = false;

function renderSiteAccess() {
  const button = q('sites');
  const hasAll = siteAccess === 'sitesGranted';
  const focusOnButton = hasAll && document.activeElement === button;
  setText('sites-status', siteAccess);
  button.hidden = hasAll;
  button.disabled = requesting || siteAccess === 'sitesChecking';
  setText('sites', siteAccess === 'sitesReadFailed' ? 'sitesRetry' : 'allowSites');
  if (focusOnButton) q('sites-status').focus();
}

async function refreshSiteAccess() {
  const revision = ++permissionRevision;
  let next;
  try {
    if (await chrome.permissions.contains(allSites)) next = 'sitesGranted';
    else {
      const { origins } = await chrome.permissions.getAll();
      next = origins?.length ? 'sitesPartial' : 'sitesUnavailable';
    }
  } catch {
    next = 'sitesReadFailed';
  }
  if (revision !== permissionRevision) return;
  siteAccess = next;
  if (next === 'sitesGranted') setText('sites-result');
  renderSiteAccess();
}

q('sites').onclick = async () => {
  if (requesting || siteAccess === 'sitesChecking' || siteAccess === 'sitesGranted') return;
  const wasFocused = document.activeElement === q('sites');
  requesting = true;
  setText('sites-result');
  renderSiteAccess();
  try {
    if (siteAccess !== 'sitesReadFailed') {
      setText('sites-result', 'sitesRequesting');
      const granted = await chrome.permissions.request(allSites);
      setText('sites-result', granted ? undefined : 'sitesDenied');
    }
  } catch {
    setText('sites-result', 'sitesRequestFailed');
  } finally {
    await refreshSiteAccess();
    requesting = false;
    renderSiteAccess();
    if (wasFocused && document.activeElement === document.body) q(siteAccess === 'sitesGranted' ? 'sites-status' : 'sites').focus();
  }
};
chrome.permissions.onAdded.addListener(refreshSiteAccess);
chrome.permissions.onRemoved.addListener(refreshSiteAccess);
renderSiteAccess();
void refreshSiteAccess();
