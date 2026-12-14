// Model APIs disagree about JSON Schema composition. Anthropic rejects it at the top
// level and some OpenAI-compatible endpoints reject it anywhere, often reported only as
// an invalid or unavailable request. A portable schema says the same thing as one plain
// shape: alternatives are merged, and what they required is written out for the model.
// It only advises the model; BLACKICE still validates every call against the real schema.
const ALTERNATIVES = ['anyOf', 'oneOf'];
const DROPPED = new Set(['anyOf', 'oneOf', 'allOf', 'not', 'if', 'then', 'else']);
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions']);
const LITERALS = new Set(['enum', 'const', 'default', 'examples', 'required']);
const NOTE_LIMIT = 6000;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const unique = values => [...new Map(values.map(value => [JSON.stringify(value), value])).values()];
const values = schema => Array.isArray(schema?.enum) ? schema.enum : schema && Object.hasOwn(schema, 'const') ? [schema.const] : null;
const allowed = (schema, value) => ({ ...schema, ...(value.length === 1 ? { const: value[0] } : { enum: value }) });

// The union of several schemas for the same value. It may accept more than any one of them.
function union(schemas) {
  const real = schemas.filter(schema => object(schema) && schema.type !== 'null');
  if (!real.length) return schemas.find(object) || {};
  const merged = { ...real[0] };
  delete merged.enum; delete merged.const;
  const types = unique(real.map(schema => schema.type));
  if (types.length > 1) for (const key of ['type', 'pattern', 'minLength', 'maxLength', 'items', 'properties']) delete merged[key];
  const literals = real.map(values);
  if (real.length > 1) for (const key of ['pattern', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'additionalProperties'])
    if (unique(real.map(schema => schema[key])).length > 1) delete merged[key];
  if (types.length === 1 && real.some(schema => schema.properties)) {
    const names = unique(real.flatMap(schema => Object.keys(schema.properties || {})));
    merged.properties = Object.fromEntries(names.map(name => [name, union(real.map(schema => schema.properties?.[name]).filter(Boolean))]));
    const required = real.map(schema => schema.required || []).reduce((all, next) => all.filter(name => next.includes(name)));
    if (required.length) merged.required = required; else delete merged.required;
  }
  if (types.length === 1 && real.length > 1 && real.some(schema => schema.items))
    merged.items = union(real.map(schema => schema.items).filter(Boolean));
  return literals.every(Boolean) ? allowed(merged, unique(literals.flat())) : merged;
}

// What an alternative demands beyond its siblings, in words.
function requirement(branch, parent) {
  const tags = Object.entries(branch.properties || {}).filter(([, schema]) => values(schema)?.length === 1);
  const skip = new Set([...(parent.required || []), ...tags.map(([name]) => name)]);
  const needs = (branch.required || []).filter(name => !skip.has(name));
  for (const key of ALTERNATIVES) {
    const choices = (branch[key] || []).map(choice => (choice.required || []).join(' with ')).filter(Boolean);
    if (choices.length) needs.push('one of: ' + unique(choices).join(' | '));
  }
  if (!needs.length) return '';
  const when = tags.map(([name, schema]) => name + '=' + values(schema)[0]).join(', ');
  return (when ? when + ' requires ' : 'requires ') + needs.join(', ');
}

function flatten(schema, notes) {
  if (!object(schema)) return schema;
  let node = Object.fromEntries(Object.entries(schema).filter(([key]) => !DROPPED.has(key)));
  const combine = (branch, every) => {
    const flat = flatten(branch, []);
    const properties = { ...node.properties };
    for (const [name, value] of Object.entries(flat.properties || {}))
      properties[name] = { ...value, ...properties[name] };
    const required = every ? unique([...(node.required || []), ...(flat.required || [])]) : node.required;
    const { properties: _properties, required: _required, additionalProperties: _closed, ...rest } = flat;
    node = { ...rest, ...node, ...(Object.keys(properties).length ? { properties } : {}), ...(required?.length ? { required } : {}) };
  };
  for (const branch of schema.allOf || []) if (object(branch) && !branch.if) combine(branch, true);
  for (const key of ALTERNATIVES) {
    const branches = (schema[key] || []).filter(object);
    if (!branches.length) continue;
    const described = branches.map(branch => requirement(branch, node)).filter(Boolean);
    if (described.length) notes.push(...(described.length === branches.length && described.every(text => text.startsWith('requires '))
      ? ['needs one of: ' + unique(described.map(text => text.slice(9))).join(' | ')] : described));
    // Alternatives that only list required names add nothing to the shape.
    const shaped = branches.map(branch => flatten(branch, [])).filter(branch => branch.type || branch.properties || branch.enum || Object.hasOwn(branch, 'const'));
    // A field is required only when every alternative requires it.
    if (shaped.length) combine(union(shaped), shaped.length === branches.length);
  }
  for (const [key, value] of Object.entries(node)) {
    if (LITERALS.has(key)) continue;
    if (SCHEMA_MAPS.has(key) && object(value)) node[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, annotated(child)]));
    else if (key === 'items' || key === 'additionalProperties') node[key] = Array.isArray(value) ? value.map(annotated) : annotated(value);
  }
  return node;
}

const summary = notes => {
  const text = unique(notes).join('; ');
  return text.length > NOTE_LIMIT ? text.slice(0, NOTE_LIMIT - 1) + '…' : text;
};
function annotated(schema) {
  const notes = [], node = flatten(schema, notes);
  return notes.length ? { ...node, description: [node.description, 'Note: ' + summary(notes) + '.'].filter(Boolean).join(' ') } : node;
}

/** A function tool's parameters in a form every model API accepts. Requirements go on
 * the parameters, because a tool's own description is delivered exactly as written. */
export function portableParameters(schema) {
  if (schema?.type === 'object' && object(schema.properties) && !/"(?:anyOf|oneOf|allOf|not|if|then|else)":/.test(JSON.stringify(schema))) return schema;
  const notes = [], node = flatten(schema, notes);
  const description = [node?.description, notes.length ? 'Required arguments: ' + summary(notes) + '.' : ''].filter(Boolean).join(' ');
  return { ...node, ...(description ? { description } : {}), type: 'object', properties: node?.properties || {} };
}

/** The same request with portable tool parameters, or null when nothing would differ. */
export function portableRequest(body) {
  let changed = false;
  const convert = schema => {
    if (!schema) return schema;
    const portable = portableParameters(schema);
    if (JSON.stringify(portable) === JSON.stringify(schema)) return schema;
    changed = true;
    return portable;
  };
  const tools = (body?.tools || []).map(tool => tool.function?.parameters ? { ...tool, function: { ...tool.function, parameters: convert(tool.function.parameters) } }
    : tool.input_schema ? { ...tool, input_schema: convert(tool.input_schema) }
    : tool.parameters ? { ...tool, parameters: convert(tool.parameters) } : tool);
  return changed ? { ...body, tools } : null;
}
