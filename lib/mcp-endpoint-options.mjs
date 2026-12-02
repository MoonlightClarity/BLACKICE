// Query mode flags are deliberately closed: credentials remain in headers.
// Preserve the original spelling in config.url; do not reserialize search params.
export function acceptsMcpEndpointQuery(search) {
  return search === '' || search === '?login' || search === '?login=';
}
