/**
 * llama.cpp 1.0 llama-server adapter.
 *
 * Router mode exposes /models, /models/load and /models/unload. Single-model
 * mode also exposes /models. Determine mode from read-only /props. Do not claim
 * to unload or change context on a single-model process we do not own.
 */
const failure = (message, code = 'LOCAL_MODEL_ERROR', status = 400) =>
  Object.assign(new Error(message), { code, status });
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 256 &&
  !id.includes('::') && !/[\x00-\x1f\x7f]/.test(id);
const loadedStatus = status => status === 'loaded' || status === 'sleeping';
const modelStatus = item => typeof item.status === 'string' ? item.status : item.status?.value;

const modelExitStatus = item => {
  const status = item.status;
  if (!status || typeof status !== 'object' || Array.isArray(status)) return {};
  return {
    ...(typeof status.failed === 'boolean' ? {failed: status.failed} : {}),
    ...(Number.isSafeInteger(status.exit_code) ? {exitCode: status.exit_code} : {}),
  };
};
const failedLoad = item => !['loading', 'loaded', 'sleeping'].includes(item.status) &&
  (['error', 'failed'].includes(item.status) || item.failed === true ||
    Number.isSafeInteger(item.exitCode) && item.exitCode !== 0);

const usableRows = response => {
  if (!Array.isArray(response?.data)) throw failure(
    'The llama.cpp server returned an unexpected model catalog. Use a compatible llama-server build.',
    'LOCAL_LLAMA_CATALOG_INVALID', 502);
  return response.data.filter(item => item && validId(item.id)).slice(0, 500);
};

/**
 * llama-server's router lists all models; a single-model server lists only
 * its active model. /props.role identifies the router without loading a model.
 */
export async function llamaCppCatalog(request) {
  const props = await request('llamacpp', '/props');
  if (props?.role === 'router') {
    const response = await request('llamacpp', '/models');
    return {
      mode: 'router',
      models: usableRows(response).map(item => ({
        id: item.id,
        displayName: item.name && typeof item.name === 'string' ? item.name.slice(0, 160) : item.id,
        loaded: loadedStatus(modelStatus(item)),
        manageable: true,
        status: modelStatus(item) || 'unknown',
        ...modelExitStatus(item),
        sizeBytes: Number.isFinite(item.size) && item.size >= 0 ? item.size : null,
        format: typeof item.meta?.quantization === 'string' ? item.meta.quantization : null,
      })),
    };
  }
  const response = await request('llamacpp', '/v1/models');
  return {
    mode: 'single',
    models: usableRows(response).map(item => ({
      id: item.id,
      displayName: item.id,
      loaded: true,
      manageable: false,
      status: props?.is_sleeping ? 'sleeping' : 'loaded',
      sizeBytes: null,
      format: null,
    })),
  };
}

async function modelInCatalog(request, model) {
  const catalog = await llamaCppCatalog(request);
  const found = catalog.models.find(item => item.id === model);
  if (!found) throw failure('This model was not found on the running llama.cpp server. Refresh the model list.',
    'LOCAL_MODEL_NOT_FOUND', 404);
  return { catalog, found };
}

export async function loadLlamaCpp(request, { model, contextLength }, {
  confirmationTimeoutMs = 60_000, now = Date.now,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  readFailureDetail = null,
} = {}) {
  // The router's /models/load accepts only {model}. A context override here
  // would silently do nothing; require startup flags or a router preset.
  if (contextLength !== undefined) throw failure(
    'Set llama.cpp context with --ctx-size or a --models-preset entry when starting llama-server; /models/load cannot change it.',
    'LOCAL_LLAMA_CONTEXT_REQUIRES_RESTART');
  // Some ready routers briefly return Loading model during child startup.
  // Retry only catalog reads within a bounded confirmation window, not a load POST.
  const deadline = now() + confirmationTimeoutMs;
  const readCatalog = async () => {
    for (;;) {
      try { return await modelInCatalog(request,model); }
      catch(cause) {
        if(cause?.code!=='LOCAL_LLAMA_LOADING')throw cause;
        const remaining=deadline-now();
        if(remaining<=0)throw failure('llama.cpp is still loading the selected model.','LOCAL_MODEL_LOAD_UNCONFIRMED',504);
        await wait(Math.min(250,remaining));
      }
    }
  };
  const { catalog, found } = await readCatalog();
  if (catalog.mode === 'single' || found.loaded) return { engine: 'llamacpp', model, loaded: true, mode: catalog.mode };
  if (found.status !== 'loading') {
    const response = await request('llamacpp', '/models/load', { body: { model }, timeoutMs: 300000 });
    if (response?.success !== true) throw failure(
      'llama.cpp did not confirm the load request.', 'LOCAL_MODEL_LOAD_UNCONFIRMED', 502);
  }
  // Router acceptance is asynchronous. Only poll the catalog; never repeat the load request.
  for (;;) {
    const after = await readCatalog();
    if (after.found.loaded) break;
    // The router installs the new loading state before acknowledging /models/load.
    // A subsequent inactive failure belongs to that attempt, even if loading was brief.
    if (failedLoad(after.found)) {
      const detail = typeof readFailureDetail === 'function' ? String(readFailureDetail() || '').trim() : '';
      const error = failure(
        'llama.cpp reported that the selected model failed to load.' +
          (Number.isSafeInteger(after.found.exitCode) ? ' Child exit code: ' + after.found.exitCode + '.' : '') +
          (detail ? ' ' + detail : ''),
        'LOCAL_MODEL_LOAD_FAILED', 502);
      if (detail) error.detail = detail;
      throw error;
    }
    const remaining = deadline - now();
    if (remaining <= 0) throw failure(
      'llama.cpp accepted the request but did not report the model loaded before the wait expired. Refresh to check its status.', 'LOCAL_MODEL_LOAD_UNCONFIRMED', 504);
    await wait(Math.min(250, remaining));
  }
  return { engine: 'llamacpp', model, loaded: true, mode: 'router' };
}

export async function unloadLlamaCpp(request, { model }) {
  const { catalog, found } = await modelInCatalog(request, model);
  if (catalog.mode === 'single') throw failure(
    'This llama.cpp server was started with a single model. Stop or restart llama-server to free its memory.',
    'LOCAL_LLAMA_UNLOAD_UNSUPPORTED', 409);
  if (!found.loaded) return { engine: 'llamacpp', model, loaded: false, mode: 'router' };
  const response = await request('llamacpp', '/models/unload', { body: { model }, timeoutMs: 30000 });
  if (response?.success !== true) throw failure(
    'llama.cpp did not confirm the unload request.', 'LOCAL_MODEL_UNLOAD_UNCONFIRMED', 502);
  const after = await modelInCatalog(request, model);
  if (after.found.loaded) throw failure(
    'llama.cpp accepted the unload request, but the model still reports loaded.',
    'LOCAL_MODEL_UNLOAD_UNCONFIRMED', 502);
  return { engine: 'llamacpp', model, loaded: false, mode: 'router' };
}
