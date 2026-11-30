import { normalizeBrowserAddress } from './browser-address.mjs';

export const browserSearchEngines = Object.freeze({
  google: { label: 'Google', url: 'https://www.google.com/search?q=' },
  bing: { label: 'Bing', url: 'https://www.bing.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
});

/** Human address-bar input; agent URL validation remains in browser-address. */
export function normalizeBrowserPersonalAddress(value, searchEngine = 'google') {
  const input = value instanceof URL ? value.href : typeof value === 'string' ? value.trim() : '';
  if (!input) return normalizeBrowserAddress(input);
  const explicit = /^[a-z][a-z\d+.-]*:/i.test(input) || input.startsWith('//');
  const hostname = /^(?:localhost\.?|[^\s/?#:@]+\.localhost)(?::\d+)?(?:[/?#]|$)/i.test(input)
    || /^(?:[^\s/?#:@]+\.)+[^\s/?#:@]+(?::\d+)?(?:[/?#]|$)/u.test(input)
    || /^\[[a-f\d:]+\](?::\d+)?(?:[/?#]|$)/i.test(input);
  if (explicit || hostname) return normalizeBrowserAddress(input);
  const query = input.startsWith('?') ? input.slice(1).trim() : input;
  if (!query) throw new TypeError('Enter a search or website address.');
  return (browserSearchEngines[searchEngine] || browserSearchEngines.google).url + encodeURIComponent(query);
}
