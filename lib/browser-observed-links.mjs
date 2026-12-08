// These are the anchor's own accessible name and destination in one observed
// frame. A link may lead to a citation or another site; it does not identify
// a surrounding card, and the observation does not establish clickability.
const genericLabel = /^(?:(?:see|view|show|read|learn|load)\s+(?:more|all)|more|less|click here|here|next|previous|back|home|menu)[\s.…›»→]*$/iu;
const privateParameter = /token|pass(?:word|wd)|secret|auth|signat|credential|api.?key|session|^(?:code|key|sig|state|ticket|jwt|sso)$/iu;
const privatePath = /(?:^|\/)(?:reset[-_]?password|password[-_]?reset|magic[-_]?link|one[-_]?time[-_]?login|access[-_]?token|auth[-_]?callback)(?:\/|$)/iu;
export const privateLinkText = /(?:\b(?:bearer|basic)\s+[a-z\d+/=_-]{10,}|\b(?:token|password|secret|signature|credential|api[ _-]?key)\s*[:=]\s*\S+)/iu;

// Kept self-contained so native capture and stored-result projection use the
// same text policy. Caller-supplied or old archive fields receive the same check.
export function publicLinkDescription(value, privatePattern = privateLinkText) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 ||
      privatePattern.test(value) || /(?:https?:\/\/|data:|mailto:|[\w.+-]+@[\w.-]+\.\w+)/iu.test(value)) return;
  return value;
}

export function publicDestination(value) {
  if (typeof value !== 'string' || value.length > 2000 || !/^https?:\/\//iu.test(value) || /[\s\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    if (url.username || url.password || url.hash || privateLinkText.test(path) || privatePath.test(path)) return null;
    for (const [key, parameter] of url.searchParams) {
      // Opaque query values can be signed or account-bound. Keep a link literal
      // or omit it; stripping query fields could change the destination.
      if (privateParameter.test(key) || /[a-z\d_+/=-]{24,}|:\/\/|[?#&=]/iu.test(parameter) || privateLinkText.test(parameter)) return null;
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
          genericLabel.test(el.name.trim()) || privateLinkText.test(el.name) || /^https?:\/\//iu.test(el.name.trim())) continue;
      const target = publicDestination(el.href);
      if (!target || target.href === source.href || seen.has(target.href)) continue;
      seen.add(target.href);
      const description = publicLinkDescription(el.linkDescription);
      links.push({frame:frame.frame, sourceOrigin:source.origin, label:el.name, href:el.href,
        ...(description ? {description} : {})});
    }
  }
  return links;
}

// Stable exact-label destinations for a predictable dependent read. This is
// not a guess at a navigation target: ambiguous, private and partially
// observed sources do not yield a binding. Keep the projection small.
export function browserUniqueLinkTargets(page) {
  if (!Array.isArray(page?.frames)||page.frameCoverage||page.frameErrors?.length||
      page.protectedContent||page.pendingInteraction||page.navigationUnsettled)return;
  const labels=new Map();
  for(const frame of page.frames){
    if(frame?.embeddingVisibility?.state==='hidden'||frame?.observation==='not-rendered')continue;
    if(!Array.isArray(frame?.elements)||frame.error||frame.protectedContent||frame.truncated||
      frame.structure?.truncated||frame.textPage?.nextAfter!=null||frame.textPage?.unavailable||
      frame.observation==='unknown')return;
    for(const el of frame.elements){
      if(el?.tag!=='a'||el.hidden===true||el.disabled===true||el.type==='hidden')continue;
      if(typeof el.name!=='string'||!el.name.trim()||el.name.length>200||
        ['__proto__','constructor','prototype'].includes(el.name)||privateLinkText.test(el.name)||
        /^https?:\/\//iu.test(el.name.trim()))continue;
      // Count even an unusable destination as an ambiguous label; filtering
      // private URLs first could turn two choices into a false unique match.
      if(!labels.has(el.name))labels.set(el.name,new Set());
      labels.get(el.name).add(typeof el.href==='string'?el.href:null);
      if(labels.size>32)return;
    }
  }
  const targets=Object.fromEntries([...labels].flatMap(([name,values])=>{
    if(values.size!==1)return [];
    const [href]=values;
    return publicDestination(href)?[[name,href]]:[];
  }));
  return Object.keys(targets).length&&Buffer.byteLength(JSON.stringify(targets))<=4096?targets:undefined;
}
