import { createHash } from 'node:crypto';

export const savedPageURL = value => /^(?:https?|file|about|chrome|chrome-extension|data|blob):/.test(value || '');
const urlKey = url => createHash('sha256').update(url).digest('hex');
const historyCountLimit = 32, historyByteLimit = 32 * 1024;

// Persist only ordinary web history. The current URL already belongs to the
// saved tab itself. A marker binds that entry to its tab without copying a data
// URL, local path, credentials or an unusually long URL into the checkpoint.
function previousEntry(entry) {
  const url = entry?.url;
  if (typeof url !== 'string' || url.length > 4096 || !savedPageURL(url)) return null;
  if (url !== 'about:blank') {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
  }
  // Chromium's opaque pageState can include submitted form bodies.
  return {url, title:typeof entry.title === 'string' ? entry.title.slice(0, 256) : ''};
}

export function tabNavigationCheckpoint(value, url) {
  if (!value || typeof url !== 'string' || !savedPageURL(url)) return null;
  const key = urlKey(url);
  if (value.urlKey !== key && value.url !== url) return null;
  const result = {urlKey:key}, position = value.position;
  if (position && (position.url === undefined || position.url === url) && Number.isFinite(position.x) && Number.isFinite(position.y))
    result.position = {x:position.x, y:position.y};
  const {entries, index} = value;
  const omitted = Number.isSafeInteger(value.omittedEntries) && value.omittedEntries > 0 ? value.omittedEntries : 0;
  if (!Array.isArray(entries) || !Number.isSafeInteger(index) || index < 0 || index >= entries.length ||
      entries[index]?.url !== url && entries[index]?.current !== true) return result;
  const selected = [[index, {current:true}]];
  let bytes = Buffer.byteLength(JSON.stringify(result)) + 160;
  // Prefer the nearest Back and Forward pages when a long history exceeds
  // either budget. Transient entries do not displace usable neighbors.
  for (let distance = 1; selected.length < historyCountLimit && (index - distance >= 0 || index + distance < entries.length); distance++) {
    for (const cursor of [index - distance, index + distance]) {
      if (cursor < 0 || cursor >= entries.length || selected.length >= historyCountLimit) continue;
      const entry = previousEntry(entries[cursor]);
      if (!entry) continue;
      const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (bytes + size > historyByteLimit) continue;
      bytes += size;
      selected.push([cursor, entry]);
    }
  }
  selected.sort((left, right) => left[0] - right[0]);
  result.index = selected.findIndex(([cursor]) => cursor === index);
  result.entries = selected.map(([, entry]) => entry);
  result.omittedEntries = omitted + entries.length - selected.length;
  return result;
}

export function captureTabNavigation(contents, url, position) {
  let entries, index;
  try {
    entries = contents.navigationHistory?.getAllEntries?.();
    index = contents.navigationHistory?.getActiveIndex?.();
  } catch { /* The current URL can still be resumed. */ }
  return tabNavigationCheckpoint({url, position:position?.url === url ? position : null, entries, index}, url);
}

export async function primeTabNavigation(contents, checkpoint, url) {
  const history = contents.navigationHistory;
  if (checkpoint?.entries && savedPageURL(url) && history?.restore && history.goToIndex && history.removeEntryAtIndex) {
    try {
      // restore() must be the first load. Select an inert entry while the
      // normal renderer containment handshake installs its native guards.
      const entries = checkpoint.entries.map(entry => entry.current ? {url, title:''} : entry);
      await history.restore({entries:[{url:'about:blank',title:''}, ...entries], index:0});
      return true;
    } catch { /* No historical site has been selected. */ }
  }
  await contents.loadURL('about:blank');
  return false;
}

export function resumeTabNavigation(contents, index) {
  const history = contents.navigationHistory;
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      contents.removeListener('did-finish-load', finished);
      contents.removeListener('did-fail-load', failed);
      contents.removeListener('destroyed', destroyed);
    };
    function finished() {
      cleanup();
      try {
        const selected = history.getActiveIndex() === index + 1;
        resolve(selected && history.removeEntryAtIndex(0) === true);
      } catch (error) { reject(error); }
    }
    function failed(event, code, description, _url, main) {
      if (main === false || event?.isMainFrame === false || code === -3) return;
      cleanup();
      reject(new Error(description || 'The saved page failed to load.'));
    }
    function destroyed() { cleanup(); reject(new Error('The saved page closed while resuming.')); }
    contents.once('did-finish-load', finished);
    contents.on('did-fail-load', failed);
    contents.once('destroyed', destroyed);
    timer = setTimeout(() => { cleanup(); reject(new Error('The saved page timed out while resuming.')); }, 20000);
    try { history.goToIndex(index + 1); }
    catch (error) { cleanup(); reject(error); }
  });
}

export function restoreDocumentScroll(position) {
  if (location.href !== position.url) return null;
  window.scrollTo({left:position.x, top:position.y, behavior:'instant'});
  return {x:window.scrollX, y:window.scrollY};
}
