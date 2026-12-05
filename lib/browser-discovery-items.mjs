// Project repeated, observed entries from a settled browser page. An entry is a
// discovery hint. A link identifies only its own target, never its parent card.
const itemHeading = /^(?:feed post|feed item|search result|article)$/i;
const socialContext = /^(?:commented|reposted(?: this)?|likes this|liked this|followed by)$/i;
const timeLine = /^(?:\d+\s*(?:[smhdwy]|mo|sec|min|hr|day|week|month|year)s?\b|just now\b|yesterday\b)/i;

function clip(text, limit) {
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim();
}

function feedEntries(frame) {
  if (typeof frame.text !== 'string') return [];
  const lines = frame.text.split(/\r?\n/).map(line => line.trim());
  const markers = lines.flatMap((line, index) => itemHeading.test(line) ? [index] : []);
  if (markers.length < 2) return [];
  const entries = [];
  for (const [index, marker] of markers.entries()) {
    const block = lines.slice(marker + 1, markers[index + 1]).filter(Boolean);
    const titleIndex = socialContext.test(block[0] || '') ? 2 : 0;
    const title = block[titleIndex];
    if (!title || title.length > 240) continue;
    const stamp = block.findIndex((line, i) => i > titleIndex && i <= titleIndex + 6 && timeLine.test(line));
    let body = stamp === -1 ? titleIndex + 1 : stamp + 1;
    if (/^follow(?:ing)?$/i.test(block[body] || '')) body++;
    const excerpt = clip(block.slice(body, body + 3).join(' '), 200);
    if (excerpt) entries.push({frame:frame.frame, title, excerpt});
  }
  for (const item of entries) {
    if (entries.filter(other => other.title === item.title).length !== 1) continue;
    const menu = frame.elements.filter(el => el?.role === 'button' && el.disabled !== true &&
      el.name === 'Open control menu for post by ' + item.title && typeof el.ref === 'string' && el.ref.length <= 200 && el.ref);
    if (menu.length === 1) {
      item.ref = menu[0].ref;
      item.controlLabel = menu[0].name;
    }
  }
  return entries;
}

function structuralEntries(frame) {
  const nodes = frame.structure?.nodes;
  if (!Array.isArray(nodes)) return [];
  const groups = new Map();
  const byId = new Map(nodes.filter(node => node && typeof node.id === 'string').map(node=>[node.id,node]));
  const navigation = node => ['nav','footer'].includes(node.tag) ||
    ['navigation','contentinfo','banner','menu','menubar'].includes(node.role);
  for (const node of byId.values()) {
    let ancestor = node;
    let group;
    const visited = new Set();
    while (ancestor && !visited.has(ancestor.id) && !navigation(ancestor)) {
      visited.add(ancestor.id);
      if (!group && (['article','li','tr'].includes(ancestor.tag) || ['article','listitem','row'].includes(ancestor.role))) group = ancestor.id;
      ancestor = byId.get(ancestor.parentId);
    }
    if (ancestor || !group) continue;
    if (!groups.has(group)) groups.set(group,[]);
    groups.get(group).push(node);
  }
  const entries = [];
  for (const members of groups.values()) {
    const heading = members.find(node => (node.role === 'heading' || /^h[1-6]$/.test(node.tag)) &&
      (typeof node.name === 'string' && node.name.trim() || typeof node.text === 'string' && node.text.trim()));
    if (!heading) continue;
    const title = clip(heading.name || heading.text,240);
    const body = members.filter(node => node !== heading && !node.ref && typeof node.text === 'string' && node.text !== title)
      .map(node=>node.text).join(' ');
    if (!body.trim()) continue;
    const item = {frame:frame.frame,title,excerpt:clip(body,200)};
    const refs = new Set(members.map(node => node.ref).filter(Boolean));
    const links = frame.elements.filter(el => el?.tag === 'a' && el.name === title && refs.has(el.ref) && el.disabled !== true);
    if (links.length === 1 && safeLink(links[0].href)) {
      item.href = links[0].href;
      item.ref = links[0].ref;
    }
    entries.push(item);
  }
  return entries;
}

function safeLink(href) {
  if (typeof href !== 'string' || href.length > 2000) return null;
  try {
    const url = new URL(href);
    return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function linkRegions(frame) {
  const nodes = frame.structure?.nodes;
  const regions = new Map();
  if (!Array.isArray(nodes)) return regions;
  const byId = new Map(nodes.filter(node=>node && typeof node.id === 'string').map(node=>[node.id,node]));
  for (const node of nodes) {
    if (!node?.ref) continue;
    let entry = false;
    let ancestor = node;
    const visited = new Set();
    while (ancestor && !visited.has(ancestor.id)) {
      visited.add(ancestor.id);
      if (['nav','footer','header'].includes(ancestor.tag) ||
          ['navigation','contentinfo','banner','menu','menubar'].includes(ancestor.role)) {
        regions.set(node.ref, 'navigation');
        break;
      }
      entry ||= ['article','li','tr'].includes(ancestor.tag) ||
        ['article','listitem','row'].includes(ancestor.role);
      ancestor = byId.get(ancestor.parentId);
    }
    if (entry && !regions.has(node.ref)) regions.set(node.ref, 'entry');
  }
  return regions;
}

function repeatedLinks(frame) {
  const regions = linkRegions(frame);
  const groups = new Map();
  const links = [];
  for (const element of frame.elements || []) {
    if (element?.tag !== 'a' || element.disabled === true || element.hidden === true ||
        typeof element.name !== 'string' || !element.name.trim() || typeof element.href !== 'string' ||
        element.href.length > 2000) continue;
    const url = safeLink(element.href);
    if (!url) continue;
    const path = url.pathname.replace(/\/$/, '');
    const parent = path.slice(0, path.lastIndexOf('/') + 1);
    // A shared pathname alone would index menus, legal notices and footer
    // categories. Require a repeated item structure or an observed item ID.
    const region = regions.get(element.ref);
    const leaf = path.slice(parent.length);
    const hasItemId = /^(?:\d+|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i.test(leaf);
    if (region === 'navigation' || (region !== 'entry' && !hasItemId)) continue;
    const group = url.origin + parent;
    if (!groups.has(group)) groups.set(group, new Set());
    groups.get(group).add(element.href);
    const item = {frame:frame.frame, title:clip(element.name,240), href:element.href};
    if (typeof element.ref === 'string' && element.ref.length <= 200 && element.ref) item.ref = element.ref;
    links.push({group,item});
  }
  return links.filter(({group}) => groups.get(group).size >= 3).map(({item}) => item);
}

export function browserDiscoveryItems(page, {start = 0, limit = 20, maxBytes = 6000, includeEmpty = false} = {}) {
  if (!Array.isArray(page?.frames) || page.protectedContent || page.pendingInteraction ||
      page.navigationUnsettled || page.externalContext || page.error || page.code || page.success === false ||
      !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(limit) || limit < 1 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1) return null;
  const entries = [];
  const seen = new Set();
  let sourceTruncated = Boolean(page.frameErrors?.length);
  for (const frame of page.frames) {
    if (!frame || typeof frame.frame !== 'string' || !frame.frame || frame.frame.length > 200 ||
        !Array.isArray(frame.elements) || frame.error || frame.protectedContent) {
      sourceTruncated = true;
      continue;
    }
    sourceTruncated ||= frame.truncated === true || frame.textPage?.nextAfter != null || frame.structure?.truncated === true;
    const structured = structuralEntries(frame);
    const flat = feedEntries(frame);
    const feed = structured.length >= flat.length ? structured : flat;
    // Profile, sharing and quoted-article URLs elsewhere in the feed do not
    // establish destinations for these posts.
    for (const item of feed.length >= 2 ? feed : repeatedLinks(frame)) {
      const key = JSON.stringify([item.frame, item.href, item.title, item.excerpt]);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(item);
    }
  }
  if ((!includeEmpty && !entries.length) || start > entries.length) return null;
  const items = [];
  const view = () => {
    const end = start + items.length;
    return {items, start, totalItems:entries.length, omittedItems:entries.length - end,
      nextStart:end < entries.length ? end : null, sourceTruncated};
  };
  for (const entry of entries.slice(start, start + limit)) {
    items.push(entry);
    if (Buffer.byteLength(JSON.stringify(view())) <= maxBytes) continue;
    items.pop();
    break;
  }
  if ((!items.length && start < entries.length) || Buffer.byteLength(JSON.stringify(view())) > maxBytes) return null;
  return view();
}
