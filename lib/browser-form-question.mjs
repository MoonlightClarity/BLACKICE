// Preserve observed states without giving site-defined attributes or class
// names the meaning of a browser-verified selection.
function observedChoice(element, node, tree) {
  const attrs = node?.attributes || {};
  const choice = {ref:element.ref,name:element.name};
  const aria = Object.fromEntries(['aria-pressed','aria-selected','aria-checked']
    .filter(key => ['true','false','mixed'].includes(attrs[key])).map(key => [key,attrs[key]]));
  if (Object.keys(aria).length) choice.aria = aria;
  const data = Object.fromEntries(['data-state','data-active','data-selected','data-checked']
    .filter(key => typeof attrs[key] === 'string' &&
      /^(?:|true|false|mixed|on|off|active|inactive|checked|unchecked|selected|unselected|indeterminate|open|closed)$/i.test(attrs[key]))
    .map(key => [key,attrs[key]]));
  if (Object.keys(data).length) choice.data = data;
  if (typeof attrs.class === 'string') {
    const tokens = attrs.class.split(/\s+/);
    // A clipped last token is not an observed complete class.
    if (tree.reasons?.includes('field-length') && attrs.class.length >= (tree.limits?.maxAttributeCodeUnits || 120))
      tokens.pop();
    const markers = tokens.filter(token => /^(?:(?:(?:is|state|option)[-_])?(?:active|inactive|checked|unchecked|selected|unselected)|_(?:active|inactive|checked|unchecked|selected|unselected)_[a-z0-9_-]{1,70})$/i.test(token));
    if (markers.length) choice.classMarkers = [...new Set(markers)].slice(0,4);
  }
  return choice;
}

// The caption describes an observed DOM group. It does not change any control's
// accessible name, browser-reported required state, value or selected state.
export function observedFormQuestions(frame) {
  const result = new Map(), tree = frame?.structure;
  if (!Array.isArray(tree?.nodes) || !Array.isArray(frame.elements) ||
      tree.truncated && (!Array.isArray(tree.reasons) || !tree.reasons.length ||
        tree.reasons.some(reason => reason !== 'field-length'))) return result;

  const nodes = tree.nodes;
  if (!nodes.some(node => node.tag === 'label' || node.tag === 'legend')) return result;
  const children = new Map(), elements = new Map(frame.elements.map(el => [el.ref,el]));
  for (const node of nodes) {
    if (!children.has(node.parentId)) children.set(node.parentId,[]);
    children.get(node.parentId).push(node);
  }
  const descendants = node => (children.get(node.id) || []).flatMap(child => [child,...descendants(child)]);
  const button = el => !['combobox','checkbox','radio','switch'].includes(el.role) && (el.tag === 'button' || el.role === 'button' ||
    el.tag === 'input' && ['button','submit','reset','image'].includes(el.type));
  const editable = el => ['input','textarea','select'].includes(el.tag) ||
    ['textbox','searchbox','combobox','spinbutton','checkbox','radio','switch'].includes(el.role);
  // Descendant containers precede their parents here, so a farther caption
  // cannot overwrite the question of a more specific group.
  for (const parent of [...nodes].reverse()) {
    if (!['div','li','td','fieldset'].includes(parent.tag)) continue;
    const direct = children.get(parent.id) || [];
    const captions = direct.filter(node => node.tag === 'label' || node.tag === 'legend');
    if (direct.length < 2 || direct.length > 5 || captions.length !== 1) continue;
    const caption = captions[0], nested = descendants(parent);
    if (nested.length > 36 || nested.filter(node => node.tag === 'label' || node.tag === 'legend').length !== 1) continue;
    const captionNodes = [caption,...descendants(caption)];
    if (captionNodes.some(node => node.kind !== 'element' || !['label','legend','span','strong','b','em','i','small','abbr','sup','p','div'].includes(node.tag) ||
        node.ref || typeof node.text === 'string' && node.text.length >= (tree.limits?.maxTextCodeUnits || 160))) continue;
    const question = captionNodes.map(node => node.text || '').join(' ').replace(/\s+/g,' ').trim();
    if (!question || question.length > 300) continue;
    const declared = caption.attributes?.for;
    if (declared && nodes.some(node => node.attributes?.id === declared && !nested.includes(node))) continue;
    const group = nested.filter(node => node.ref).map(node => elements.get(node.ref))
      .filter(el => el && (!el.hidden || el.uploadOnly) && !['element','scroll-region','group','region'].includes(el.role));
    if (!group.length || group.length > 12 || group.some(el => result.has(el.ref))) continue;
    const fields = group.filter(el => editable(el) && !button(el));
    let targets = group;
    if (fields.length === 1) {
      const field = fields[0], other = group.filter(el => el !== field);
      if (other.length) {
        // Combo widgets can place an unnamed icon button next to the sole
        // answer field. The caption describes the field, never that button.
        if (other.length !== 1 || field.role !== 'combobox' || !button(other[0]) || other[0].name?.trim() ||
            nested.find(node => node.ref === field.ref)?.parentId !== nested.find(node => node.ref === other[0].ref)?.parentId) continue;
      }
      targets = fields;
    } else if (group.length < 2 || !group.every(el => button(el) && el.name?.trim()) ||
        new Set(group.map(el => el.name)).size !== group.length) continue;
    const association = {question,refs:targets.map(el=>el.ref),relation:'nearby-label'};
    if (targets.length > 1)
      association.choices = targets.map(el => observedChoice(el,nested.find(node => node.ref === el.ref),tree));
    for (const el of targets) result.set(el.ref,association);
  }
  return result;
}
