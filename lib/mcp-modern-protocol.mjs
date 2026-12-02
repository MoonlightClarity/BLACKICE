// MCP 2026-07-28 tool-client wire rules. No server-request capabilities are advertised.
// Sources: modelcontextprotocol.io/specification/2026-07-28/basic/versioning
// and basic/transports/{stdio,streamable-http}.
export const MCP_MODERN_PROTOCOL = '2026-07-28';
const META = 'io.modelcontextprotocol/';
export const MCP_LEGACY_PROTOCOLS = Object.freeze(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message, code = 'MCP_PROTOCOL') => Object.assign(new Error(message), { code, status: 400 });

export function modernMcpParams(params = {}, clientInfo) {
  if (!object(params) || params._meta !== undefined && !object(params._meta)) throw fail('MCP request metadata must be an object.');
  const meta = { ...params._meta, [META + 'protocolVersion']: MCP_MODERN_PROTOCOL, [META + 'clientCapabilities']: {} };
  // Reserved claims describe this host, never a tool argument or caller-supplied envelope.
  delete meta[META + 'clientInfo'];
  delete meta[META + 'logLevel'];
  if (object(clientInfo) && typeof clientInfo.name === 'string' && typeof clientInfo.version === 'string') meta[META + 'clientInfo'] = { ...clientInfo };
  return { ...params, _meta: meta };
}

export function decodeModernMcpResult(result, method) {
  if (method === 'server/discover' && (!object(result) || result.resultType === undefined)) throw fail('The discovery reply has an unrecognized legacy-compatible result shape.', 'MCP_DISCOVERY_UNRECOGNIZED');
  if (!object(result)) throw fail('The modern MCP server returned an invalid result.');
  if (result.resultType === 'input_required') {
    throw fail('The MCP server requested an input exchange this client does not support. No automatic follow-up call was sent; inspect the server state before trying again.', 'MCP_INPUT_REQUIRED');
  }
  if (result.resultType !== 'complete') throw fail('The modern MCP server did not return a complete result. No automatic retry was sent.');
  if (method === 'tools/call' && !Array.isArray(result.content)) throw fail('The modern MCP tool returned a complete result without a content array.');
  const { resultType, ...value } = result;
  return value;
}

export function readModernMcpDiscovery(result) {
  if (!object(result) || !Array.isArray(result.supportedVersions) || !result.supportedVersions.length ||
      result.supportedVersions.some(version => typeof version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(version)) || !object(result.capabilities)) {
    throw fail('The discovery reply has an unrecognized legacy-compatible result shape.', 'MCP_DISCOVERY_UNRECOGNIZED');
  }
  if (!result.supportedVersions.includes(MCP_MODERN_PROTOCOL)) {
    if (result.supportedVersions.some(version => MCP_LEGACY_PROTOCOLS.includes(version))) throw fail('Server discovery offers a supported legacy MCP version.', 'MCP_DISCOVERY_LEGACY');
    throw fail('The tool server does not advertise a supported modern MCP version. This client supports ' + MCP_MODERN_PROTOCOL + '.', 'MCP_UNSUPPORTED_PROTOCOL');
  }
  const serverInfo = result._meta?.[META + 'serverInfo'];
  return { protocol: MCP_MODERN_PROTOCOL, capabilities: result.capabilities, serverInfo: object(serverInfo) ? serverInfo : {} };
}

/** This classifier is used only for the harmless discovery request, never for tool replay. */
export function canFallbackMcpDiscovery(error, transport) {
  if (!error || error.name === 'AbortError' || error.code === 'ABORT_ERR' || error.code === 'MCP_AUTH_REQUIRED') return false;
  const status = error.httpStatus;
  if (Number.isInteger(status) && (status === 401 || status === 403 || status === 408 || status === 429 || status >= 500)) return false;
  if (error.rpcCode === -32022) {
    const supported = error.supportedProtocols;
    return Array.isArray(supported) && supported.length > 0 && supported.every(version => typeof version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(version)) &&
      !supported.includes(MCP_MODERN_PROTOCOL) && supported.some(version => MCP_LEGACY_PROTOCOLS.includes(version));
  }
  if ([-32020, -32021].includes(error.rpcCode)) return false;
  if (['MCP_DISCOVERY_UNRECOGNIZED', 'MCP_DISCOVERY_LEGACY'].includes(error.code)) return true;
  // Legacy implementations use different pre-initialize RPC errors. The stdio
  // specification explicitly forbids limiting fallback to just MethodNotFound.
  if (Number.isInteger(error.rpcCode)) return true;
  if (transport === 'stdio') return error.code === 'MCP_TIMEOUT' ||
    error.code === 'MCP_STDIO_STARTUP_FAILED' && error.startup?.cause === 'process-exited' && !error.startup?.spawnError;
  return transport === 'http' && error.code === 'MCP_HTTP' && [400, 404, 405].includes(status);
}

const schemaMaps = ['patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies'];
const schemaValues = ['items', 'prefixItems', 'additionalItems', 'contains', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'contentSchema'];
// RFC 9110 tchar, including the literal backtick via its character escape.
const headerToken = /^[!#$%&'*+\-.^_\x60|~0-9A-Za-z]+$/;

/** Compile only statically reachable property paths; malformed declarations exclude that tool. */
export function compileMcpHeaderBindings(inputSchema) {
  if (!object(inputSchema)) throw fail('MCP tool inputSchema must be an object.', 'MCP_TOOL_SCHEMA');
  const bindings = [], names = new Set(), stack = [{ node: inputSchema, path: [], reachable: true }];
  while (stack.length) {
    const { node, path, reachable } = stack.pop();
    if (!object(node)) continue;
    if (Object.hasOwn(node, 'x-mcp-header')) {
      if (!reachable || !path.length) throw fail('x-mcp-header is only supported on properties reachable through properties keys.', 'MCP_TOOL_SCHEMA');
      const name = node['x-mcp-header'];
      if (typeof name !== 'string' || !headerToken.test(name)) throw fail('x-mcp-header must be a nonempty HTTP token without spaces or control characters.', 'MCP_TOOL_SCHEMA');
      if (!['string', 'integer', 'boolean'].includes(node.type)) throw fail('x-mcp-header requires a string, integer, or boolean property type.', 'MCP_TOOL_SCHEMA');
      if (names.has(name.toLowerCase())) throw fail('x-mcp-header names must be unique without regard to letter case.', 'MCP_TOOL_SCHEMA');
      names.add(name.toLowerCase()); bindings.push({ name, path, type: node.type });
    }
    if (object(node.properties)) for (const [key, value] of Object.entries(node.properties)) stack.push({ node: value, path: [...path, key], reachable });
    for (const key of schemaMaps) if (object(node[key])) for (const value of Object.values(node[key])) stack.push({ node: value, path, reachable: false });
    for (const key of schemaValues) {
      const values = Array.isArray(node[key]) ? node[key] : [node[key]];
      for (const value of values) if (object(value)) stack.push({ node: value, path, reachable: false });
    }
  }
  return bindings;
}

function encodedHeader(value) {
  const text = String(value);
  if (text.length && /^[\t\x20-\x7e]*$/.test(text) && text === text.trim() && !(text.startsWith('=?base64?') && text.endsWith('?='))) return text;
  return '=?base64?' + Buffer.from(text, 'utf8').toString('base64') + '?=';
}
function valueAtPath(args, path) {
  let value = args;
  for (const key of path) {
    if (!object(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

/** Build transport-owned routing headers from the exact request body and admitted tool schema. */
export function modernMcpHttpHeaders(message, bindings = []) {
  if (!object(message) || typeof message.method !== 'string' || !/^[\x21-\x7e]+$/.test(message.method) ||
      message.params?._meta?.[META + 'protocolVersion'] !== MCP_MODERN_PROTOCOL) throw fail('The modern MCP request has invalid routing metadata.');
  const headers = { 'MCP-Protocol-Version': MCP_MODERN_PROTOCOL, 'Mcp-Method': message.method };
  const source = message.method === 'resources/read' ? 'uri' : ['tools/call', 'prompts/get'].includes(message.method) ? 'name' : null;
  if (source) {
    if (typeof message.params[source] !== 'string') throw fail('The modern MCP request is missing its routing name.');
    headers['Mcp-Name'] = encodedHeader(message.params[source]);
  }
  if (message.method === 'tools/call') for (const binding of bindings) {
    const value = valueAtPath(message.params.arguments, binding.path);
    if (value === undefined || value === null) continue;
    if (binding.type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== binding.type) throw fail('An MCP header parameter does not match its declared primitive type or safe integer range.', 'MCP_ARGUMENTS');
    headers['Mcp-Param-' + binding.name] = encodedHeader(value);
  }
  return headers;
}
