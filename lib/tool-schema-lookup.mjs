// A tool with many actions publishes them as one union, too large for a model to pick from
// reliably. This reads one action's call shapes out of the attached schema, searches them, and
// names the shape a rejected call was closest to. It never decides whether a call is valid.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fixed = schema => object(schema) && Object.hasOwn(schema, 'const') ? [schema.const] : Array.isArray(schema?.enum) ? schema.enum : null;
const branches = schema => (schema?.oneOf || schema?.anyOf || []).filter(branch => object(branch?.properties));
const open = schema => object(schema) && !Object.keys(schema).length;
const NAME = 'relay_tool_schema';

const actionsOf = schema => [...new Set([...(fixed(schema?.properties?.action) || []), ...branches(schema).flatMap(branch => fixed(branch.properties.action) || [])])].map(String);
const shapesFor = (schema, action) => branches(schema).filter(branch => !branch.properties.action || fixed(branch.properties.action)?.includes(action));
const oneOfNames = branch => (branch.oneOf || branch.anyOf || []).map(choice => (choice.required || []).join(' with ')).filter(Boolean);

function describe(branch, root) {
  const required = branch.required || root.required || [];
  const values = {}, optional = [];
  for (const [name, schema] of Object.entries(branch.properties || {})) {
    if (name === 'action') continue;
    const allowed = fixed(schema);
    if (allowed && allowed.length < 12) values[name] = allowed.length === 1 ? allowed[0] : allowed;
    else if (!open(schema) && !required.includes(name)) optional.push(name);
  }
  const either = [...new Set(oneOfNames(branch))];
  return { required, ...(either.length ? { oneOf: either } : {}), ...(Object.keys(values).length ? { values } : {}), ...(optional.length ? { optional } : {}) };
}

/** The call shapes of one tool action, smallest first. */
export function actionContract(tool, action) {
  const schema = tool.inputSchema || {}, shapes = shapesFor(schema, action);
  const listed = shapes.length ? shapes.map(shape => describe(shape, schema))
    : [{ required: schema.required || [], optional: Object.keys(schema.properties || {}).filter(name => name !== 'action' && !(schema.required || []).includes(name)) }];
  const distinct = [...new Map(listed.map(shape => [JSON.stringify(shape), shape])).values()].sort((a, b) => a.required.length - b.required.length);
  const fields = [...new Set(distinct.flatMap(shape => [...shape.required, ...(shape.oneOf || []), ...(shape.optional || [])]))];
  const notes = Object.fromEntries(fields.flatMap(name => {
    const text = schema.properties?.[name]?.description;
    return text ? [[name, String(text).slice(0, 240)]] : [];
  }));
  return { tool: tool.name, ...(action === undefined ? {} : { action }), shapes: distinct.slice(0, 24), ...(Object.keys(notes).length ? { fields: notes } : {}) };
}

/** What to change so a rejected call fits its nearest shape, or '' when this schema cannot say.
 * Only field names that the schema itself declares are repeated back. */
export function closestShapeAdvice(tool, args) {
  const schema = tool?.inputSchema;
  if (!object(args) || typeof args.action !== 'string') return '';
  const shapes = shapesFor(schema, args.action);
  if (!shapes.length) return '';
  const present = Object.keys(args);
  const scored = shapes.map(shape => {
    const missing = (shape.required || []).filter(name => !Object.hasOwn(args, name));
    const extra = shape.additionalProperties === false ? present.filter(name => !Object.hasOwn(shape.properties, name) && Object.hasOwn(schema.properties || {}, name)) : [];
    const wrong = present.filter(name => { const allowed = fixed(shape.properties[name]); return allowed && !allowed.includes(args[name]); });
    const unknown = shape.additionalProperties === false ? present.filter(name => !Object.hasOwn(shape.properties, name) && !Object.hasOwn(schema.properties || {}, name)).length : 0;
    const either = oneOfNames(shape);
    const choose = either.length && !either.some(names => names.split(' with ').every(name => Object.hasOwn(args, name))) ? [...new Set(either)] : [];
    return { shape, missing, extra, unknown, wrong, choose, score: missing.length + extra.length + wrong.length * 2 + (choose.length ? 1 : 0) };
  }).sort((a, b) => a.score - b.score);
  const best = scored[0];
  const changes = [
    best.missing.length ? 'add ' + best.missing.join(', ') : '',
    best.choose.length ? 'add one of ' + best.choose.join(' | ') : '',
    best.extra.length ? 'remove ' + best.extra.join(', ') : '',
    best.unknown ? 'remove ' + best.unknown + ' field' + (best.unknown > 1 ? 's' : '') + ' this tool does not have' : '',
    ...best.wrong.map(name => 'set ' + name + ' to ' + fixed(best.shape.properties[name]).join(' or '))
  ].filter(Boolean);
  // Nothing to change at this level: the mismatch is inside a value, so say nothing rather than guess.
  if (!changes.length) return '';
  const required = describe(best.shape, schema).required;
  return ('Closest ' + args.action + ' shape requires ' + required.join(', ') + '; ' + changes.join('; ') + '.').slice(0, 600);
}

// Everyday words for things the action names say differently.
const SAME = { check: 'click', uncheck: 'click', tick: 'click', toggle: 'click', button: 'click', link: 'click', enter: 'fill', input: 'fill', dropdown: 'select', visit: 'navigate', goto: 'navigate' };

function search(tools, query) {
  const typed = String(query).toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  const words = [...new Set([...typed, ...typed.map(word => SAME[word]).filter(Boolean)])];
  const rows = tools.flatMap(tool => (actionsOf(tool.inputSchema).length ? actionsOf(tool.inputSchema).filter(action => action !== 'describe') : [undefined]).map(action => {
    const contract = actionContract(tool, action);
    const sentences = String(tool.description || '').split(/(?<=[.;])\s+|\n+/).filter(text => action && text.toLowerCase().includes(action.toLowerCase())).join(' ');
    const name = (tool.name + ' ' + (action || '')).toLowerCase();
    const body = (sentences + ' ' + JSON.stringify(contract.shapes) + ' ' + Object.values(contract.fields || {}).join(' ') + (action ? '' : ' ' + tool.description)).toLowerCase();
    const score = words.reduce((total, word) => total + (name.includes(word) ? 5 : 0) + (body.includes(word) ? 1 : 0), 0);
    return { tool: tool.name, ...(action === undefined ? {} : { action }), score, ...(sentences ? { about: sentences.slice(0, 200) } : {}) };
  }));
  return rows.filter(row => row.score > 0).sort((a, b) => b.score - a.score).slice(0, 8).map(({ score, ...row }) => row);
}

export const TOOL_SCHEMA_TOOL = {
  type: 'function',
  name: NAME,
  description: 'Look up exactly how to call an attached tool. Give tool and action to get that action\'s required and allowed arguments, or query to search tool actions by words. With only tool, lists its actions.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    tool: { type: 'string', maxLength: 100 }, action: { type: 'string', maxLength: 100 }, query: { type: 'string', maxLength: 300 } } }
};

// Worth a lookup only when the union is too large to read in place; small ones keep their catalog unchanged.
export const hasCallShapes = tool => branches(tool?.inputSchema).length >= 12;

export function createToolSchemaHandler(attached) {
  return async call => {
    const reply = (value, success = true) => ({ success, contentItems: [{ type: 'inputText', text: JSON.stringify(value) }] });
    let args; try { args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments || {}; } catch { args = null; }
    if (!object(args)) return reply({ code: 'TOOL_ARGUMENTS_INVALID', message: 'Supply a JSON object.' }, false);
    const tools = attached().filter(tool => !tool.namespace && tool.name !== NAME);
    const names = tools.map(tool => tool.name);
    if (args.query) return reply({ matches: search(args.tool ? tools.filter(tool => tool.name === args.tool) : tools, args.query), tools: names });
    if (!args.tool) return reply({ tools: names });
    const tool = tools.find(item => item.name === args.tool);
    if (!tool) return reply({ code: 'TOOL_NOT_ATTACHED', tools: names }, false);
    const actions = actionsOf(tool.inputSchema);
    if (!actions.length) return reply(actionContract(tool));
    if (!args.action) return reply({ tool: tool.name, actions });
    if (!actions.includes(args.action)) return reply({ code: 'TOOL_ACTION_INVALID', tool: tool.name, actions }, false);
    return reply(actionContract(tool, args.action));
  };
}
