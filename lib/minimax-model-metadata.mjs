import { spawn } from 'node:child_process';
import { REASONING_LEVELS } from '../public/reasoning-model.mjs';

const FRAME_LIMIT = 8 * 1024 * 1024;
const PAYLOAD_LIMIT = 4 * 1024 * 1024;
const OUTPUT_LIMIT = 3 * FRAME_LIMIT;
const REQUEST_ID = 'blackice-model-metadata';
const TRANSPORT = 'desktopService/transport';
const URL = 'http://localhost/minimax-desktop/api/v1/models/list';
const fail = message => Object.assign(new Error(message), {code:'MINIMAX_MODEL_METADATA'});
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);
const utf8 = new TextDecoder('utf-8',{fatal:true});
const nativeEfforts = new Set(['default', ...REASONING_LEVELS]);

function reasoningSettings(row) {
  const settings = {};
  const rawThinking = row.thinking_config?.default_value;
  if (rawThinking != null) {
    if (![true, false, 'true', 'false'].includes(rawThinking))
      throw fail('MiniMax Code returned an invalid thinking default.');
    settings.defaultThinking = rawThinking === true || rawThinking === 'true';
    const mode = row.thinking_config.mode;
    if ((mode === 'forced_on' && !settings.defaultThinking) || (mode === 'forced_off' && settings.defaultThinking))
      throw fail('MiniMax Code returned a thinking default inconsistent with its thinking mode.');
  }
  const options = row.effort_options;
  if (options != null) {
    if (!Array.isArray(options) || options.some(option => !nativeEfforts.has(option)) || new Set(options).size !== options.length)
      throw fail('MiniMax Code returned invalid model effort options.');
    settings.effortOptions = options;
  }
  if (row.default_effort != null) {
    if (!nativeEfforts.has(row.default_effort) || (options && !options.includes(row.default_effort)))
      throw fail('MiniMax Code returned an invalid model effort default.');
    settings.defaultEffort = row.default_effort;
  }
  return settings;
}

function metadata(bytes) {
  let body;
  try { body = JSON.parse(utf8.decode(bytes)); } catch { throw fail('MiniMax Code returned malformed model metadata.'); }
  if (!Array.isArray(body?.models)) throw fail('MiniMax Code did not return a model list.');
  const seen = new Set();
  return body.models.map(row => {
    if (!record(row) || !isId(row.provider_id) || !isId(row.model_id)) throw fail('MiniMax Code returned an invalid model identity.');
    const id = JSON.stringify([row.provider_id,row.model_id]);
    if (seen.has(id)) throw fail('MiniMax Code returned a duplicate model identity.');
    seen.add(id);
    if (row.enabled != null && typeof row.enabled !== 'boolean') throw fail('MiniMax Code returned invalid model availability.');
    if (row.thinking_config != null && !record(row.thinking_config)) throw fail('MiniMax Code returned invalid thinking settings.');
    const mode = row.thinking_config?.mode;
    if (mode != null && !['forced_on','forced_off','switchable'].includes(mode)) throw fail('MiniMax Code returned an unrecognized thinking mode.');
    // The window MiniMax Code is set to use; its larger option costs more usage and is chosen there.
    const window = row.context_limit ?? row.default_context_limit;
    return {providerId:row.provider_id, modelId:row.model_id, ...(mode != null && {mode}), ...(row.enabled != null && {enabled:row.enabled}), ...reasoningSettings(row),
      ...(Number.isSafeInteger(window) && window > 0 && {contextWindowTokens:window})};
  });
}

function payload(value) {
  if (typeof value === 'string') return Buffer.from(value);
  if (value?.encoding !== 'base64' || typeof value.data !== 'string' || value.data.length > FRAME_LIMIT)
    throw fail('MiniMax Code sent an invalid model metadata payload.');
  const data = Buffer.from(value.data, 'base64');
  if (data.toString('base64') !== value.data) throw fail('MiniMax Code sent invalid base64 model metadata.');
  return data;
}

function receive(child, closed, timeoutMs, signal) {
  return new Promise((resolve,reject) => {
    const lines = [], chunks = [];
    let started = false, accepted = false, ended = false, ready = false, settled = false;
    let lineBytes = 0, received = 0, payloadBytes = 0, nextSeq;
    const timer = setTimeout(() => finish(fail('MiniMax Code timed out while reading model metadata.')), timeoutMs);
    const aborted = () => finish(signal.reason || fail('MiniMax Code model discovery was cancelled.'));
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer); signal?.removeEventListener('abort', aborted);
      child.stdout.off('data', onData);
      if (error) reject(error); else resolve(result);
    }
    function send(message) {
      child.stdin.write(JSON.stringify(message) + '\n', error => { if (error) finish(fail('MiniMax Code closed the model metadata input.')); });
    }
    function inspect(frame) {
      if (!record(frame) || frame.id !== REQUEST_ID) throw fail('MiniMax Code sent an unexpected model metadata stream.');
      if (!Number.isSafeInteger(frame.seq) || frame.seq < 0 || (nextSeq !== undefined && frame.seq !== nextSeq) || ended)
        throw fail('MiniMax Code sent out-of-order model metadata.');
      nextSeq = frame.seq + 1;
      if (frame.type === 'response-start' && !started) {
        if (frame.status !== 200) throw fail('MiniMax Code rejected the model catalog request (HTTP ' + (Number.isInteger(frame.status) ? frame.status : 'unknown') + ').');
        started = true; return;
      }
      if (frame.type === 'stream-chunk' && started) {
        const bytes = payload(frame.payload);
        payloadBytes += bytes.length;
        if (payloadBytes > PAYLOAD_LIMIT) throw fail('MiniMax Code model metadata exceeds its size limit.');
        chunks.push(bytes);
        send({method:TRANSPORT,params:{frame:{type:'stream-credit',id:REQUEST_ID,credits:1}}});
        return;
      }
      if (frame.type === 'stream-done' && started) { ended = true; return; }
      throw fail('MiniMax Code did not deliver a complete model metadata stream.');
    }
    function message(line) {
      let data;
      try { data = JSON.parse(utf8.decode(line)); } catch { throw fail('MiniMax Code sent invalid JSON on its app-server connection.'); }
      if (!record(data)) throw fail('MiniMax Code sent an invalid app-server message.');
      if (data.id !== undefined) {
        if (data.error || !record(data.result)) throw fail('MiniMax Code rejected the model metadata protocol request.');
        if (data.id === 1 && !ready) {
          const r = data.result;
          if (r.protocolVersion !== 1 || r.capabilities?.desktopService?.transportProtocolVersion !== 2 || r.serverInfo?.name !== 'mcode-app-server')
            throw fail('Unsupported MiniMax Code app-server identity or metadata protocol.');
          ready = true;
          send({method:'initialized'});
          send({id:2,method:TRANSPORT,params:{frame:{type:'request',id:REQUEST_ID,method:'GET',url:URL,headers:{accept:'application/json'}}}});
          return;
        }
        if (data.id !== 2 || !ready || accepted || data.result.accepted !== true || data.result.requestId !== REQUEST_ID)
          throw fail('MiniMax Code did not acknowledge the model metadata request.');
        accepted = true;
      } else if (data.method === TRANSPORT && ready) {
        inspect(data.params?.frame);
      } else if (data.method !== 'account/updated') {
        throw fail('Unexpected message on the MiniMax Code model metadata connection.');
      }
      if (accepted && ended) finish(null,metadata(Buffer.concat(chunks,payloadBytes)));
    }
    function onData(chunk) {
      try {
        received += chunk.length;
        if (received > OUTPUT_LIMIT) throw fail('MiniMax Code app-server output exceeds its size limit.');
        let start = 0;
        while (!settled && start < chunk.length) {
          const end = chunk.indexOf(10,start), part = chunk.subarray(start,end < 0 ? chunk.length : end);
          lineBytes += part.length;
          if (lineBytes > FRAME_LIMIT) throw fail('MiniMax Code app-server message exceeds its size limit.');
          if (part.length) lines.push(part);
          if (end < 0) break;
          if (lineBytes) message(Buffer.concat(lines,lineBytes));
          lines.length = 0; lineBytes = 0; start = end + 1;
        }
      } catch (cause) { finish(cause); }
    }
    child.stdout.on('data',onData);
    child.once('error',() => finish(fail('MiniMax Code model metadata process could not start.')));
    child.stdin.on('error',() => finish(fail('MiniMax Code model metadata input failed.')));
    child.stdout.on('error',() => finish(fail('MiniMax Code model metadata output failed.')));
    closed.then(() => finish(fail('MiniMax Code exited before completing model discovery.')));
    if (signal?.aborted) { aborted(); return; }
    signal?.addEventListener('abort',aborted,{once:true});
    send({id:1,method:'initialize',params:{protocolVersion:1,clientInfo:{name:'blackice-model-metadata'},capabilities:{desktopService:{transportProtocolVersion:2}}}});
  });
}

async function waitForClose(closed, ms) {
  let timer;
  try {
    return await Promise.race([closed,new Promise(resolve => { timer = setTimeout(() => resolve(null),ms); })]);
  } finally { clearTimeout(timer); }
}

/** One native DesktopService.ListModels GET over MCode's local stdio transport. */
export async function readMiniMaxModelMetadata({command, args, cwd, env = process.env, signal, timeoutMs = 30000, closeGraceMs = 2000}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 || !Number.isSafeInteger(closeGraceMs) || closeGraceMs < 1 || closeGraceMs > 10000)
    throw fail('Invalid MiniMax Code model discovery timeouts.');
  if (signal?.aborted) throw signal.reason || fail('MiniMax Code model discovery was cancelled.');
  const child = spawn(command,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const closed = new Promise(resolve => child.once('close',(code,signal) => resolve({code,signal})));
  let reply, error;
  try { reply = await receive(child,closed,timeoutMs,signal); } catch (cause) { error = cause; }
  child.stdin.end();
  let termination = await waitForClose(closed,closeGraceMs);
  if (!termination) {
    child.kill('SIGKILL');
    termination = await waitForClose(closed,5000);
    if (!termination) throw fail('Could not confirm MiniMax Code model metadata process shutdown.');
    error ??= fail('MiniMax Code model metadata process did not shut down cleanly.');
  }
  if (error) throw error;
  if (termination.code !== 0 || termination.signal) throw fail('MiniMax Code model metadata process exited abnormally.');
  return reply;
}
