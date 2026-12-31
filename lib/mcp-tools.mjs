const object = value => value && typeof value === 'object' && !Array.isArray(value);
const id = { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,39}$', maxLength: 40 };
const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const scopes = { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: text(200),
  description: 'Allowed tool names, or ["*"] for all tools on this named connection. Omitted save/grant scope allows all tools.' };

export const MCP_TOOL = {
  type: 'function',
  name: 'relay_mcp',
  description: 'Manage and call outbound MCP tool servers in this conversation. save requires connection with id and transport; HTTP uses url, stdio uses command and args. Saving grants this conversation access. connections lists its grants. grant/revoke require connectionId; grant optionally scopes tools to exact names or ["*"]. tools requires connectionId and returns current schemas, optionally filtered by query (pass refresh: true to reconnect and reload a changed server catalog in one call). call requires connectionId, name and arguments matching the discovered schema. disconnect closes the server session; remove deletes the saved connection. Credentials use env for stdio or headers for HTTP and remain bound to their destination. Discovery does not authorize an external action beyond the user request. Inspect receipts after uncertain calls before choosing another action.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: ['connections', 'save', 'grant', 'revoke', 'tools', 'call', 'disconnect', 'remove'] },
      connectionId: id,
      connection: {
        type: 'object', additionalProperties: false, required: ['id', 'transport'],
        properties: {
          id, name: text(120), transport: { type: 'string', enum: ['stdio', 'http'] },
          enabled: { type: 'boolean' }, timeoutMs: { type: 'integer', minimum: 1000, maximum: 180000 },
          command: text(2000), args: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 10000 } },
          cwd: { type: 'string', maxLength: 32767 }, url: text(8192),
          env: { type: 'object', maxProperties: 100, additionalProperties: { type: 'string', maxLength: 20000 } },
          headers: { type: 'object', maxProperties: 100, additionalProperties: { type: 'string', maxLength: 20000 } },
        },
      },
      tools: scopes,
      name: text(200),
      arguments: { type: 'object', additionalProperties: true, description: 'Arguments for the exact tool schema returned by tools.' },
      query: { type: 'string', maxLength: 256 },
      refresh: { type: 'boolean', description: 'With action:"tools", reconnects and reloads the server tool catalog.' },
    },
  },
};

const fields = Object.freeze({
  connections: [],
  save: ['connection', 'tools'],
  grant: ['connectionId', 'tools'],
  revoke: ['connectionId'],
  tools: ['connectionId', 'query', 'refresh'],
  call: ['connectionId', 'name', 'arguments'],
  disconnect: ['connectionId'],
  remove: ['connectionId'],
});
const connectionFields = new Set(Object.keys(MCP_TOOL.inputSchema.properties.connection.properties));
function invalid(message) { return Object.assign(new Error(message), { code: 'MCP_VALIDATION' }); }
export function validateMcpArguments(value) {
  if (!object(value) || !Object.hasOwn(fields, value.action)) throw invalid('Choose a supported relay_mcp action from its attached schema.');
  const allowed = new Set(['action', ...fields[value.action]]);
  const unsupported = Object.keys(value).filter(key => !allowed.has(key));
  if (unsupported.length) throw invalid('Unsupported fields for ' + value.action + ': ' + unsupported.join(', ') + '.');
  if (value.action !== 'connections' && value.action !== 'save' &&
      (typeof value.connectionId !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(value.connectionId)))
    throw invalid('This action requires the exact saved connectionId.');
  if (value.action === 'save') {
    if (!object(value.connection)) throw invalid('save requires a connection object.');
    if (value.connection.enabled !== undefined && typeof value.connection.enabled !== 'boolean') throw invalid('Connection enabled must be Boolean.');
    if (Object.keys(value.connection).some(key => !connectionFields.has(key))) throw invalid('The connection contains fields outside its attached schema.');
    if (typeof value.connection.id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(value.connection.id) ||
        !['stdio', 'http'].includes(value.connection.transport)) throw invalid('A connection requires a valid id and stdio or http transport.');
  }
  if (value.action === 'call') {
    if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200) throw invalid('call requires the exact discovered tool name.');
    if (value.arguments !== undefined && !object(value.arguments)) throw invalid('Tool arguments must be an object.');
  }
  if (value.query !== undefined && (typeof value.query !== 'string' || value.query.length > 256)) throw invalid('Tool query must be at most 256 characters.');
  if (value.refresh !== undefined && typeof value.refresh !== 'boolean') throw invalid('Tool refresh must be Boolean.');
  if (value.tools !== undefined && (!Array.isArray(value.tools) || !value.tools.length || value.tools.length > 500 ||
      value.tools.some(name => typeof name !== 'string' || !name.trim() || name.length > 200) ||
      new Set(value.tools).size !== value.tools.length || value.tools.includes('*') && value.tools.length !== 1))
    throw invalid('Use distinct tool names, or ["*"] alone, for the connection scope.');
  return value;
}

export function createMcpToolHandler({ manager, conversationId, execute, signal, onEvent = () => {}, beforeDispatch } = {}) {
  if (!manager || typeof execute !== 'function' || typeof conversationId !== 'string' || !conversationId)
    throw new TypeError('The native MCP handler needs a manager, trusted conversation identity and executor.');
  return async (call, context = {}) => {
    const signals = [...new Set([signal, context.signal].filter(Boolean))];
    const activeSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    activeSignal?.throwIfAborted();
    let args;
    try {
      if (call?.name !== MCP_TOOL.name || call.namespace) throw invalid('This is the native relay_mcp interface.');
      args = validateMcpArguments(typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments);
    } catch (error) {
      const code = 'MCP_VALIDATION', message = error.code === code ? error.message : 'Tool arguments must be a valid JSON object.';
      const receipt = { action: typeof args?.action === 'string' ? args.action : null, actionDispatched: false, outcome: 'not-dispatched', code };
      return { success: false, code, receipt, actionDispatched: false, operationOutcome: 'not-dispatched',
        contentItems: [{ type: 'inputText', text: JSON.stringify({ code, message, actionDispatched: false, operationOutcome: 'not-dispatched' }) }] };
    }
    return execute({ ...args, manager, conversationId, signal: activeSignal, onEvent, beforeDispatch });
  };
}
