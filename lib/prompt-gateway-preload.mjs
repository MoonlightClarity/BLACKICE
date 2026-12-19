// Optional ESM preload used ONLY when the user explicitly enables Prompt Gateway
// for a Node-based subscription CLI (such as MiniMax Code). Redirects allowlisted
// LLM inference requests to BLACKICE's local loopback Prompt Gateway.

const gatewayUrl = process.env.BLACKICE_PROMPT_GATEWAY_URL;
const gatewayToken = process.env.BLACKICE_PROMPT_GATEWAY_TOKEN;

const INTERCEPT_HOSTS = new Set([
  'api.minimax.io',
  'api.minimaxi.com',
  'agent.minimax.io',
  'agent.minimaxi.com',
  'agent.minimax.cn',
]);

function shouldIntercept(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (!INTERCEPT_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return /\/(?:messages|chat\/completions|responses)(?:\?|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

if (gatewayUrl && gatewayToken && typeof globalThis.fetch === 'function') {
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = function blackicePromptGatewayFetch(input, init) {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    if (rawUrl && shouldIntercept(rawUrl)) {
      const target = new URL(rawUrl);
      const nextUrl = gatewayUrl.replace(/\/+$/, '') + target.pathname + target.search;
      const headers = new Headers(
        init?.headers ?? (typeof input === 'object' && input && 'headers' in input ? input.headers : undefined),
      );
      headers.set('x-blackice-gateway-target', rawUrl);
      headers.set('x-blackice-gateway-token', gatewayToken);
      if (input instanceof Request) {
        return originalFetch(new Request(nextUrl, {
          method: init?.method || input.method,
          headers,
          body: init?.body !== undefined ? init.body : input.body,
          signal: init?.signal || input.signal,
          duplex: 'half',
        }));
      }
      return originalFetch(nextUrl, { ...(init || {}), headers });
    }
    return originalFetch(input, init);
  };
}
