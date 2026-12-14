import { isOpenRouterProvider } from '../public/provider-catalog.mjs';

// Where gateways and their app listings can find BLACKICE. OpenRouter keys an app by this address.
const APP_URL = 'https://github.com/MoonlightClarity/BLACKICE';
const APP_AGENT = `BLACKICE (+${APP_URL})`;

/**
 * OpenRouter's app attribution identifies this actual desktop agent, rather
 * than impersonating one of the hosted/approved agent apps, and lists it in
 * OpenRouter's public app pages and rankings. OpenRouter keeps two categories.
 */
export const BLACKICE_OPENROUTER_HEADERS = Object.freeze({
  'HTTP-Referer': APP_URL,
  'X-OpenRouter-Title': 'BLACKICE',
  'X-OpenRouter-Categories': 'personal-agent,programming-app',
  'User-Agent': APP_AGENT,
});

// Preserve the existing import name for integrations using this helper.
export const RELAY_OPENROUTER_HEADERS = BLACKICE_OPENROUTER_HEADERS;

const isVercelGateway = config => {
  try { return new URL(config?.baseUrl).hostname === 'ai-gateway.vercel.sh'; } catch { return false; }
};

// Every API is told which app is calling; the gateways with their own app listings also get theirs.
function appHeaders(config) {
  if (isOpenRouterProvider(config)) return { ...BLACKICE_OPENROUTER_HEADERS };
  if (isVercelGateway(config)) return { 'http-referer': APP_URL, 'x-title': 'BLACKICE', 'User-Agent': APP_AGENT };
  return { 'User-Agent': APP_AGENT };
}

export function providerRequestHeaders(config, userHeaders = {}) {
  const headers = appHeaders(config);
  // X-Title is OpenRouter's legacy alias of X-OpenRouter-Title. A user who
  // explicitly supplies that alias is intentionally overriding our default.
  if (Object.keys(userHeaders).some(name => /^(?:x-title|x-openrouter-title)$/i.test(name))) {
    delete headers['X-OpenRouter-Title'];
  }
  for (const [name, value] of Object.entries(userHeaders)) {
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
    }
    headers[name] = value;
  }
  return headers;
}
