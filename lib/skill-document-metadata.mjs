/** Pure projection of a skill document for catalog discovery and indexed storage. */
export function skillDocumentTitle(content){
 const front=/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(content);
 const body=content.slice(front?.[0].length??(content.startsWith('\uFEFF')?1:0));
 let fence;
 for(const line of body.split(/\r?\n/)){
  const marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if(fence){
   if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=undefined;
   continue;
  }
  if(marker){fence=marker[1];continue;}
  const heading=/^ {0,3}#[ \t]+(.+)$/.exec(line)?.[1]?.trim();
  const title=heading?.replace(/(?:^|[ \t]+)#+[ \t]*$/,'').trim();
  if(title)return title;
 }
 return null;
}

export const SKILL_ACTIVATION_FACETS = new Set(['substantive-analysis','dependent-work','competing-interpretations','judgment','resource-allocation']);
const ACTIVATION = SKILL_ACTIVATION_FACETS;
export const SKILL_DELIVERY_MODES = new Set(['always','hook','auto','on_demand']);

/** Remove legacy `delivery: archived` from YAML frontmatter without altering body or other fields. */
export function stripArchivedDeliveryFrontmatter(content) {
 if (typeof content !== 'string') return content;
 const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
 const body = bom ? content.slice(1) : content;
 const eol = body.includes('\r\n') ? '\r\n' : '\n';
 const front = /^---[ \t]*\r?\n([\s\S]{0,8192}?)\r?\n---[ \t]*(\r?\n|$)/.exec(body);
 if (!front) return content;
 const lines = front[1].split(/\r?\n/);
 const kept = lines.filter(line => !/^delivery:[ \t]*archived[ \t]*$/i.test(line));
 if (kept.length === lines.length) return content;
 const rest = body.slice(front[0].length);
 if (kept.every(line => !line.trim())) return `${bom}${rest}`;
 return `${bom}---${eol}${kept.join(eol)}${eol}---${front[2]}${rest}`;
}

/** Set or update the `delivery:` field in a skill's YAML frontmatter without altering its body. */
export function skillWithDelivery(content, delivery) {
 const mode = String(delivery || '').trim().toLowerCase();
 if (!SKILL_DELIVERY_MODES.has(mode)) throw Object.assign(new Error('Unsupported skill delivery mode.'), { status: 400 });
 const text = typeof content === 'string' ? content : '';
 const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
 const body = bom ? text.slice(1) : text;
 const eol = body.includes('\r\n') ? '\r\n' : '\n';
 const front = /^---[ \t]*\r?\n([\s\S]{0,8192}?)\r?\n---[ \t]*(\r?\n|$)/.exec(body);
 if (front) {
  const lines = front[1].split(/\r?\n/);
  const idx = lines.findIndex(line => /^delivery:[ \t]*/.test(line));
  if (idx >= 0) lines[idx] = `delivery: ${mode}`;
  else lines.push(`delivery: ${mode}`);
  return `${bom}---${eol}${lines.join(eol)}${eol}---${front[2]}${body.slice(front[0].length)}`;
 }
 return `${bom}---${eol}delivery: ${mode}${eol}---${eol}${body}`;
}

function parseListField(raw){
 if(typeof raw!=='string')return [];
 return [...new Set(raw.replace(/^\[|\]$/g,'').split(',').map(v=>v.trim().replace(/^['"]|['"]$/g,'')).filter(Boolean))];
}

export function extractCompactSkillSection(content,{maxChars=3200}={}){
 if(typeof content!=='string'||!content.trim())return null;
 const match=/^## (?:Compact|Every turn|Every goal turn)[ \t]*\r?\n([\s\S]*?)(?=^#{1,2}[ \t]|(?![\s\S]))/im.exec(content);
 const section=match?.[1]?.trim();
 if(!section)return null;
 return section.length<=maxChars?section:section.slice(0,maxChars).trim();
}

export function skillApplicability(content,base={}){
 const text=typeof content==='string'?content.replace(/^\uFEFF/,''):'';
 const match=/^---[ \t]*\r?\n([\s\S]{0,8192}?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
 const fields={};
 if(match)for(const line of match[1].split(/\r?\n/)){
  const m=/^(activation|applies_to|does_not_apply_to|scope|description|delivery|triggers|match|exclude_modes):[ \t]*(.*)$/.exec(line);
  if(m&&!Object.hasOwn(fields,m[1]))fields[m[1]]=m[2].slice(0,500);
 }
 const clean=v=>String(v||'').replace(/\s+/g,' ').trim();
 const body=match?text.slice(match[0].length):text;
 const intro=body.replace(/^\s*#[ \t]+[^\r\n]+[\r\n]+/,'').trim().split(/\r?\n\s*\r?\n|\r?\n\s*#{1,6}\s/)[0]?.trim();
 const baseActivation=Array.isArray(base.activation)?base.activation.filter(v=>ACTIVATION.has(v)):[];
 const declared=Object.hasOwn(fields,'activation')||baseActivation.length>0;
 const activation=[...new Set((Object.hasOwn(fields,'activation')?parseListField(fields.activation):baseActivation).filter(v=>ACTIVATION.has(v)))];
 const rawDelivery=clean(fields.delivery).toLowerCase();
 const legacyArchived=rawDelivery==='archived';
 const deliveryDeclared=SKILL_DELIVERY_MODES.has(rawDelivery);
 const baseDelivery=SKILL_DELIVERY_MODES.has(String(base.delivery||'').toLowerCase())?String(base.delivery).toLowerCase():null;
 const delivery=deliveryDeclared?rawDelivery:(baseDelivery||'on_demand');
 const triggersDeclared=Object.hasOwn(fields,'triggers');
 const triggers=triggersDeclared
  ?parseListField(fields.triggers).map(t=>t.toLowerCase()).slice(0,16)
  :(Array.isArray(base.triggers)?[...new Set(base.triggers.map(t=>String(t||'').trim().toLowerCase()).filter(Boolean))].slice(0,16):[]);
 const matchDeclared=Object.hasOwn(fields,'match');
 const matchTerms=matchDeclared?parseListField(fields.match).map(t=>t.toLowerCase()).slice(0,32):(Array.isArray(base.match)?[...new Set(base.match.map(t=>String(t||'').trim().toLowerCase()).filter(Boolean))].slice(0,32):[]);
 const excludeModesDeclared=Object.hasOwn(fields,'exclude_modes');
 const excludeModes=excludeModesDeclared
  ?parseListField(fields.exclude_modes).map(m=>m.toLowerCase()).slice(0,16)
  :(Array.isArray(base.excludeModes)?[...new Set(base.excludeModes.map(m=>String(m||'').trim().toLowerCase()).filter(Boolean))].slice(0,16):[]);
 const description=clean(fields.description||fields.applies_to||(!/^(?:#|[-*]\s|`{3}|~{3}|>)/.test(intro||'')?intro:'')||base.description||base.summary||base.appliesWhen).slice(0,260);
 return {description,activation,activationDeclared:declared,delivery,deliveryDeclared,...(legacyArchived?{legacyArchived:true}:{}),triggers,triggersDeclared,match:matchTerms,matchDeclared,...(excludeModes.length?{excludeModes}:{}),...(excludeModesDeclared?{excludeModesDeclared:true}:{}),appliesWhen:clean(fields.applies_to||base.appliesWhen).slice(0,500),scope:clean(fields.scope||base.scope).slice(0,500),exclusions:clean(fields.does_not_apply_to).slice(0,500)};
}
