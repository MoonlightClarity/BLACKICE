// These are the anchor's own accessible name and destination in one observed
// frame. A link may lead to a citation or another site; it does not identify
// a surrounding card, and the observation does not establish clickability.
const genericLabel = /^(?:(?:see|view|show|read|learn|load)\s+(?:more|all)|more|less|click here|here|next|previous|back|home|menu)[\s.…›»→]*$/iu;
const privateParameter = /token|pass(?:word|wd)|secret|auth|signat|credential|api.?key|session|^(?:code|key|sig|state|ticket|jwt|sso)$/iu;
const privatePath = /(?:^|\/)(?:reset[-_]?password|password[-_]?reset|magic[-_]?link|one[-_]?time[-_]?login|access[-_]?token|auth[-_]?callback)(?:\/|$)/iu;
const privateText = /(?:\b(?:bearer|basic)\s+[a-z\d+/=_-]{10,}|\b(?:token|password|secret|signature|credential|api[ _-]?key)\s*[:=]\s*\S+)/iu;

function publicDestination(value) {
  if (typeof value !== 'string' || value.length > 2000 || !/^https?:\/\//iu.test(value) || /[\s\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    if (url.username || url.password || url.hash || privateText.test(path) || privatePath.test(path)) return null;
    for (const [key, parameter] of url.searchParams) {
      // Opaque query values can be signed or account-bound. Keep a link literal
      // or omit it; stripping query fields could change the destination.
      if (privateParameter.test(key) || /[a-z\d_+/=-]{24,}|:\/\/|[?#&=]/iu.test(parameter) || privateText.test(parameter)) return null;
    }
    return url;
  } catch { return null; }
}

export function browserObservedLinks(page, represented = []) {
  const links = [];
  const seen = new Set(represented.map(item => publicDestination(item.href)?.href).filter(Boolean));
  for (const frame of page.frames) {
    if (frame.observation === 'not-rendered' || frame.embeddingVisibility?.state === 'hidden') continue;
    let source;
    try { source = new URL(frame.url); } catch { continue; }
    if (!['https:', 'http:'].includes(source.protocol) || source.username || source.password) continue;
    for (const el of frame.elements) {
      if (el?.tag !== 'a' || el.hidden === true || el.disabled === true || el.type === 'hidden' ||
          typeof el.name !== 'string' || el.name.length > 500 || !/\p{L}/u.test(el.name) ||
          genericLabel.test(el.name.trim()) || privateText.test(el.name) || /^https?:\/\//iu.test(el.name.trim())) continue;
      const target = publicDestination(el.href);
      if (!target || target.href === source.href || seen.has(target.href)) continue;
      seen.add(target.href);
      links.push({frame:frame.frame, sourceOrigin:source.origin, label:el.name, href:el.href});
    }
  }
  return links;
}
