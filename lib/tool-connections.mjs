import { createHash, randomUUID } from 'node:crypto';
import { ConnectionManager, connectionToolResult } from './mcp.mjs';

const fail = (message, code = 'MCP_CONNECTION_INVALID', status = 400) => Object.assign(new Error(message), { code, status });
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const check = signal => { if (signal?.aborted) throw Object.assign(fail('Connected tool cancelled.', 'ABORT_ERR'), { name: 'AbortError' }); };
const identity = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || value.includes('\0')) throw fail('A trusted conversation identity is required.', 'MCP_CHAT_REQUIRED');
  return value;
};
const connectionIdentity = value => {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(value)) throw fail('Choose a valid named tool connection.');
  return value;
};
const keyFor = (conversationId, connectionId) => JSON.stringify([identity(conversationId), connectionIdentity(connectionId)]);
const destination = config => createHash('sha256').update(JSON.stringify([config.transport, config.command, config.args, config.cwd, config.url])).digest('hex');
const scopeTools = (value = ['*']) => {
  if (!Array.isArray(value) || !value.length || value.length > 500 || value.some(name => typeof name !== 'string' || !name.trim() || name.length > 200 || name.includes('\0'))) throw fail('A grant needs one to 500 exact tool names, or ["*"] for all tools.');
  if (value.includes('*')) { if (value.length !== 1) throw fail('Use ["*"] alone when granting all tools.'); return ['*']; }
  return [...new Set(value)];
};

/** Generic outbound MCP registry. Legacy retired connections are never imported. */
export class ToolConnectionManager extends ConnectionManager {
  constructor(options = {}) { super({ ...options, registryKind: 'tool' }); this.grants = new Map(); this.revoking = new Map(); }
  restoreAdditionalState(value) {
    if (value.grants !== undefined && !Array.isArray(value.grants)) throw fail('Saved tool-connection grants could not be read.');
    this.grants.clear();
    for (const entry of value.grants || []) {
      if (!object(entry) || typeof entry.revision !== 'string' || !entry.revision || !/^[a-f0-9]{64}$/.test(entry.destination || '')) throw fail('Saved tool-connection grant is invalid.');
      const key = keyFor(entry.conversationId, entry.connectionId), tools = scopeTools(entry.tools), config = this.configs.get(entry.connectionId);
      // A stale grant is retained as inaccessible metadata. It never authorizes a
      // replacement endpoint, and a supported destination change removes it.
      this.grants.set(key, { conversationId: entry.conversationId, connectionId: entry.connectionId, destination: entry.destination, revision: entry.revision, tools });
      if (!config) this.grants.delete(key);
    }
  }
  beforeConnectionChange(config, previous, grants) {
    if (previous && (destination(previous) !== destination(config) || previous.enabled !== config.enabled)) this.deleteConnectionGrants(config.id, grants);
  }
  beforeConnectionRemove(connectionId, grants) { this.deleteConnectionGrants(connectionId, grants); }
  deleteConnectionGrants(connectionId, grants) {
    for (const [key, grant] of grants) if (grant.connectionId === connectionId) grants.delete(key);
  }
  grantView(grant) { return { connectionId: grant.connectionId, tools: [...grant.tools], revision: grant.revision }; }
  assertManagementGrant(conversationId, connectionId, toolName, expectedGrant) {
    const key = keyFor(conversationId, connectionId), grant = this.grants.get(key), config = this.configs.get(connectionId);
    if (this.revoking.has(key) || !grant || !config || grant.destination !== destination(config) || expectedGrant && grant.revision !== expectedGrant.revision) throw fail('This conversation has no current grant for that tool connection. Grant access before discovering or calling it.', 'MCP_GRANT_REQUIRED', 403);
    if (toolName !== undefined && !grant.tools.includes('*') && !grant.tools.includes(toolName)) throw fail('That tool is outside this conversation’s connection grant.', 'MCP_TOOL_NOT_GRANTED', 403);
    return grant;
  }
  assertGrant(conversationId, connectionId, toolName, expectedGrant) {
    const grant = this.assertManagementGrant(conversationId, connectionId, toolName, expectedGrant);
    if (this.configs.get(connectionId).enabled === false) throw fail('This tool connection is disabled. Enable it before discovering or calling tools.', 'MCP_CONNECTION_DISABLED', 403);
    return grant;
  }
  connectionsForChat(conversationId) {
    identity(conversationId);
    const connections = [];
    for (const config of this.configs.values()) {
      const key = keyFor(conversationId, config.id), grant = this.grants.get(key);
      if (!this.revoking.has(key) && grant && grant.destination === destination(config)) connections.push({ ...this.public(config), grant: this.grantView(grant) });
    }
    return connections;
  }
  grant(conversationId, connectionId, { tools = ['*'] } = {}) {
    const key = keyFor(conversationId, connectionId), allowed = scopeTools(tools);
    return this.track(async () => {
      await this.init();
      const config = this.configs.get(connectionId);
      if (!config) throw fail('Choose an existing tool connection.');
      if (this.mutations.has(connectionId)) throw fail('This tool connection is being updated.', 'MCP_BUSY');
      const grant = { conversationId, connectionId, tools: allowed, destination: destination(config), revision: randomUUID() };
      await this.persist((configs, grants) => {
        if (configs.get(connectionId) !== config) throw fail('This tool connection changed before its grant was saved.', 'MCP_BUSY');
        grants.set(key, grant);
      });
      this.emit('status', this.status());
      return { granted: true, grant: this.grantView(grant) };
    });
  }
  revoke(conversationId, connectionId) {
    const key = keyFor(conversationId, connectionId);
    return this.track(async () => {
      await this.init();
      // Deny dispatch immediately, including while the queued disk update is pending.
      const pending = Symbol(); this.revoking.set(key, pending);
      let existed;
      try {
        await this.persist((_configs, grants) => { existed = grants.delete(key); });
      } finally { if (this.revoking.get(key) === pending) this.revoking.delete(key); }
      this.emit('status', this.status());
      return { revoked: true, previouslyGranted: existed, connectionId };
    });
  }
  async saveForChat(conversationId, input, { tools } = {}) {
    identity(conversationId); await this.init();
    const previous = this.configs.get(input?.id);
    const priorGrant = previous ? this.assertManagementGrant(conversationId, previous.id) : null;
    const allowed = scopeTools(tools ?? priorGrant?.tools ?? ['*']);
    let grant;
    const connection = await this.save(input, (config, priorConfig, grants) => {
      if (priorConfig) this.assertManagementGrant(conversationId, config.id, undefined, priorGrant);
      grant = { conversationId, connectionId: config.id, tools: allowed, destination: destination(config), revision: randomUUID() };
      grants.set(keyFor(conversationId, config.id), grant);
    });
    return { connection, granted: true, grant: this.grantView(grant) };
  }
  async toolsForChat(conversationId, connectionId, { query = '', refresh = false, signal } = {}) {
    await this.init(); check(signal);
    const grant = this.assertGrant(conversationId, connectionId);
    const catalog = await super.tools(connectionId, { query, refresh, signal, allowedTools: grant.tools });
    check(signal); this.assertGrant(conversationId, connectionId, undefined, grant);
    return { ...catalog, grant: this.grantView(grant) };
  }
  async callForChat(conversationId, connectionId, name, args, { signal, beforeDispatch, onDispatch } = {}) {
    await this.init(); check(signal);
    const grant = this.assertGrant(conversationId, connectionId, name);
    return super.call(connectionId, name, args, {
      signal, beforeDispatch,
      onDispatch: () => {
        this.assertGrant(conversationId, connectionId, name, grant);
        onDispatch?.();
      },
    });
  }
}

/**
 * Runtime gateway. conversationId comes from the native runtime, never from
 * model-supplied arguments. Explicit grant affects only that conversation.
 */
export async function executeToolConnection({ manager, conversationId, action, connection, connectionId, tools, name, arguments: toolArguments = {}, query, refresh = false, signal, beforeDispatch, onEvent = () => {} } = {}) {
  const receipt = { action, connectionId: connectionId || connection?.id || null, actionDispatched: false, outcome: 'not-dispatched', ...(name ? { toolName: name } : {}) };
  const safe = value => manager?.safe ? manager.safe(value) : value;
  const text = value => ({ type: 'inputText', text: typeof value === 'string' ? (manager?.redact ? manager.redact(value) : value) : JSON.stringify(safe(value)) });
  const finish = result => ({ ...result, receipt, actionDispatched: receipt.actionDispatched, operationOutcome: receipt.outcome, contentItems: [...(result.contentItems || []), text({ connectedTool: receipt })] });
  let upstreamResult;
  try {
    check(signal); identity(conversationId);
    if (!(manager instanceof ToolConnectionManager)) throw fail('Generic tool connections are unavailable.', 'MCP_CONNECTIONS_UNAVAILABLE');
    if (!['save', 'connections', 'grant', 'revoke', 'tools', 'call', 'disconnect', 'remove'].includes(action)) throw fail('Choose save, connections, grant, revoke, tools, call, disconnect or remove.');
    await manager.init(); check(signal);
    if (action === 'connections') { receipt.outcome = 'observed'; return finish({ success: true, contentItems: [text({ connections: manager.connectionsForChat(conversationId) })] }); }
    if (action === 'save') {
      if (!object(connection)) throw fail('Supply a connection configuration.');
      await beforeDispatch?.(); check(signal);
      const result = await manager.saveForChat(conversationId, connection, { tools }); receipt.outcome = 'saved';
      return finish({ success: true, contentItems: [text(result)] });
    }
    connectionIdentity(connectionId);
    if (action === 'grant') {
      await beforeDispatch?.(); check(signal);
      const result = await manager.grant(conversationId, connectionId, { tools }); receipt.outcome = 'granted';
      return finish({ success: true, contentItems: [text(result)] });
    }
    if (action === 'revoke') {
      await beforeDispatch?.(); check(signal);
      const result = await manager.revoke(conversationId, connectionId); receipt.outcome = 'revoked';
      return finish({ success: true, contentItems: [text(result)] });
    }
    const grant = action === 'disconnect' || action === 'remove'
      ? manager.assertManagementGrant(conversationId, connectionId)
      : manager.assertGrant(conversationId, connectionId, action === 'call' ? name : undefined);
    receipt.grantRevision = grant.revision;
    onEvent({ type: 'connection.action', action, connectionId, toolName: name, message: `Connected tool · ${name || action}` }); check(signal);
    if (action === 'tools') {
      const result = await manager.toolsForChat(conversationId, connectionId, { query, refresh, signal }); receipt.outcome = 'observed';
      return finish({ success: true, contentItems: [text(result)] });
    }
    if (action === 'disconnect' || action === 'remove') {
      await beforeDispatch?.(); check(signal); manager.assertManagementGrant(conversationId, connectionId, undefined, grant);
      const result = await manager[action](connectionId); receipt.outcome = action === 'remove' ? 'removed' : 'disconnected';
      return finish({ success: true, contentItems: [text(result)] });
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || !object(toolArguments)) throw fail('Supply a discovered tool name and an arguments object.');
    const value = await manager.callForChat(conversationId, connectionId, name, toolArguments, {
      signal, beforeDispatch,
      onDispatch: () => { receipt.actionDispatched = true; },
    });
    receipt.outcome = value?.isError === true ? 'tool-error' : 'completed';
    upstreamResult = await connectionToolResult(manager, value);
    check(signal); return finish(upstreamResult);
  } catch (error) {
    const known = receipt.outcome === 'completed' || receipt.outcome === 'tool-error';
    if (!known) receipt.outcome = receipt.actionDispatched ? 'unknown' : 'not-dispatched';
    receipt.code = error?.code || 'MCP_CONNECTION_ERROR';
    if (signal?.aborted || error?.name === 'AbortError') {
      throw Object.assign(error, { receipt, actionDispatched: receipt.actionDispatched, operationOutcome: receipt.outcome, ...(upstreamResult ? { connectedToolResult: finish(upstreamResult) } : {}) });
    }
    const authChallenge = error?.authChallenge ? safe({ ...error.authChallenge, connectionId: receipt.connectionId,
      alternative: { condition: 'provider-accepts-separately-issued-authorization-header', tool: 'relay_mcp', action: 'save',
        field: 'connection.headers.Authorization', afterSave: { action: 'tools', connectionId: receipt.connectionId } } }) : undefined;
    const startup = error?.startup ? { startup: error.startup } : {};
    return finish({ success: false, code: receipt.code, ...startup, ...(authChallenge ? { authChallenge } : {}), contentItems: [text({ code: receipt.code, message: error?.message || String(error), ...startup, ...(authChallenge ? { authChallenge } : {}) })] });
  }
}
