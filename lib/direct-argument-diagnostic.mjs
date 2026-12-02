// Failure explanation only. The existing validator remains the admission authority.
const types = new Set(['object', 'array', 'string', 'integer', 'number', 'boolean', 'null']);
const bounds = ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties'];
const field = name => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Return only canonical schema names, types and bounds; never rejected values. */
export function directArgumentDiagnostic(value, schema, valid) {
  const issues = [], seen = new Set();
  let visited = 0, truncated = false;
  const add = (path, reason, spec = {}) => {
    const item = { path, reason };
    try {
      if (types.has(spec.type)) item.expectedType = spec.type;
      else if (Array.isArray(spec.type)) item.expectedTypes = [...new Set(spec.type.filter(type => types.has(type)))];
      for (const key of bounds) if (typeof spec[key] === 'number' && Number.isFinite(spec[key])) item[key] = spec[key];
    } catch { /* Optional schema facts stay absent when unavailable. */ }
    const key = JSON.stringify(item);
    if (seen.has(key)) return;
    seen.add(key);
    if (issues.length >= 8) { truncated = true; return; }
    issues.push(item);
  };
  const discriminator = spec => object(spec) && (Object.hasOwn(spec, 'const')
    ? spec.const === null || ['string', 'number', 'boolean'].includes(typeof spec.const)
    : Array.isArray(spec.enum) && spec.enum.length > 0 && spec.enum.length <= 64
      && spec.enum.every(item => item === null || ['string', 'number', 'boolean'].includes(typeof item)));
  const selectBranch = (current, spec) => {
    const variants = spec.oneOf || spec.anyOf;
    if (!object(current) || !Array.isArray(variants) || !variants.length) return null;
    if (variants.length > 128) { truncated = true; return null; }
    for (const [name, candidate] of Object.entries(variants[0]?.properties || {})) {
      if (++visited > 128) { truncated = true; return null; }
      if (!field(name) || !Object.hasOwn(current, name) || !discriminator(candidate)) continue;
      const matches = []; let eligible = true;
      for (const branch of variants) {
        if (++visited > 128) { truncated = true; return null; }
        const child = branch?.properties?.[name];
        // A broad or optional branch can still match; it cannot select a variant.
        if (!(spec.required || []).includes(name) && !(branch?.required || []).includes(name) || !discriminator(child)) { eligible = false; break; }
        if (valid(current[name], child)) matches.push(branch);
      }
      if (eligible && matches.length === 1) return matches[0];
    }
    return null;
  };
  const walk = (current, spec, path = [], depth = 0, canonicalProperties = {}) => {
    if (++visited > 128 || depth > 6) { truncated = true; add(path, 'inspection-limit'); return true; }
    try {
      if (!object(spec) || typeof valid !== 'function') { add(path, 'inspection-unavailable'); return true; }
      if (valid(current, spec)) return false;
      const branch = selectBranch(current, spec);
      const unionExplained = branch ? walk(current, branch, path, depth + 1, { ...canonicalProperties, ...spec.properties }) : false;
      if (spec.type === 'object' && object(current)) {
        let explained = unionExplained;
        for (const name of spec.required || []) if (!Object.hasOwn(current, name)) {
          explained = true;
          if (field(name)) add([...path, name], 'missing-required', spec.properties?.[name]);
          else add(path, 'missing-required');
        }
        if (spec.additionalProperties === false) {
          let unknown = false;
          for (const name of Object.keys(current)) if (!Object.hasOwn(spec.properties || {}, name)) {
            explained = true;
            if (field(name) && Object.hasOwn(canonicalProperties, name)) add([...path, name], 'unexpected-field');
            else unknown = true;
          }
          if (unknown) add(path, 'unexpected-fields', spec);
        }
        if (Number.isFinite(spec.minProperties) && Object.keys(current).length < spec.minProperties) {
          add(path, 'below-minimum-properties', spec); explained = true;
        }
        for (const [name, child] of Object.entries(spec.properties || {})) {
          if (visited >= 128 || issues.length >= 8) { truncated = true; break; }
          if (field(name) && Object.hasOwn(current, name) && walk(current[name], child, [...path, name], depth + 1)) explained = true;
        }
        if (!explained) add(path, spec.oneOf || spec.anyOf ? 'union-constraint' : 'schema-constraint', spec);
      } else if (spec.type === 'array' && Array.isArray(current)) {
        if (Number.isFinite(spec.minItems) && current.length < spec.minItems) add(path, 'below-minimum-items', spec);
        else if (Number.isFinite(spec.maxItems) && current.length > spec.maxItems) add(path, 'above-maximum-items', spec);
        else {
          let explained = false;
          for (const child of current) {
            if (visited >= 128 || issues.length >= 8) { truncated = true; break; }
            if (walk(child, spec.items, [...path, '*'], depth + 1)) explained = true;
          }
          if (!explained) add(path, spec.oneOf || spec.anyOf ? 'union-constraint' : 'schema-constraint', spec);
        }
      } else {
        const type = spec.type;
        const wrongType = type === 'integer' ? !Number.isSafeInteger(current)
          : type === 'number' ? typeof current !== 'number' || !Number.isFinite(current)
            : type === 'array' ? !Array.isArray(current)
              : type === 'object' ? !object(current)
                : type === 'null' ? current !== null
                  : typeof type === 'string' && types.has(type) ? typeof current !== type : false;
        let reason = wrongType ? 'invalid-type' : 'schema-constraint';
        if (!wrongType && typeof current === 'number') {
          if (Number.isFinite(spec.minimum) && current < spec.minimum) reason = 'below-minimum';
          else if (Number.isFinite(spec.maximum) && current > spec.maximum) reason = 'above-maximum';
        } else if (!wrongType && typeof current === 'string') {
          if (Number.isFinite(spec.minLength) && current.length < spec.minLength) reason = 'below-minimum-length';
          else if (Number.isFinite(spec.maxLength) && current.length > spec.maxLength) reason = 'above-maximum-length';
        }
        if (reason === 'schema-constraint' && (spec.oneOf || spec.anyOf || Array.isArray(type))) reason = 'union-constraint';
        if (!unionExplained || reason !== 'union-constraint') add(path, reason, spec);
      }
      return true;
    } catch {
      add(path, 'inspection-unavailable'); return true;
    }
  };
  walk(value, schema);
  return issues.length ? { version: 1, stage: 'argument-validation', issues, ...(truncated ? { truncated: true } : {}) } : null;
}

const errorFacts = new WeakMap();
const description = issue => {
  const expected = issue.expectedType || issue.expectedTypes?.join(' or ');
  const range = issue.minimum !== undefined || issue.maximum !== undefined
    ? 'range ' + (issue.minimum ?? 'unbounded') + ' to ' + (issue.maximum ?? 'unbounded')
    : issue.minLength !== undefined || issue.maxLength !== undefined
      ? 'length ' + (issue.minLength ?? 0) + ' to ' + (issue.maxLength ?? 'unbounded')
      : issue.minItems !== undefined || issue.maxItems !== undefined
        ? 'items ' + (issue.minItems ?? 0) + ' to ' + (issue.maxItems ?? 'unbounded') : '';
  return (issue.path.length ? issue.path.join('.') : 'arguments') + ': ' + issue.reason
    + (expected ? '; expected ' + expected : '') + (range ? '; ' + range : '');
};

/** Associate facts with this exact host rejection; arbitrary error properties are ignored. */
export function withDirectArgumentDiagnostic(error, value, schema, valid) {
  const diagnostic = directArgumentDiagnostic(value, schema, valid);
  if (diagnostic) {
    errorFacts.set(error, diagnostic);
    const message = diagnostic.issues.map(description).join('. ');
    error.message += ' Invalid arguments: ' + message.slice(0, 1200) + (message.length > 1200 ? '…' : '') + '.';
  }
  return error;
}

export function directArgumentErrorFacts(error) {
  const value = error && (typeof error === 'object' || typeof error === 'function') ? errorFacts.get(error) : null;
  return value ? { argumentDiagnostic: structuredClone(value) } : {};
}
