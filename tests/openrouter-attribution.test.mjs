import test from 'node:test';
import assert from 'node:assert/strict';
import { RELAY_OPENROUTER_HEADERS, providerRequestHeaders } from '../lib/openrouter-attribution.mjs';

const router = { preset: 'openrouter', type: 'compatible', baseUrl: 'https://openrouter.ai/api/v1' };
const api = { preset: 'compatible', type: 'compatible', baseUrl: 'https://some-other-gateway.example/api/v1' };

test('OpenRouter is truthfully identified as the BLACKICE agent, listed publicly, without impersonating an approved harness', () => {
  const headers=providerRequestHeaders(router);
  assert.deepEqual(headers, RELAY_OPENROUTER_HEADERS);
  assert.equal(headers['X-OpenRouter-Title'], 'BLACKICE');
  assert.equal(headers['X-OpenRouter-Categories'], 'personal-agent,programming-app');
  assert.equal(headers['X-OpenRouter-App-Visibility'], undefined);
  assert.equal(headers['HTTP-Referer'], 'https://github.com/MoonlightClarity/BLACKICE');
});

test('OpenRouter attribution respects explicit custom headers regardless of case and legacy title aliases', () => {
  const input = { 'http-referer': 'https://example.net/real-relay-instance', 'x-title': 'Custom Relay', 'X-OpenRouter-Categories': 'programming-app', 'x-openrouter-app-visibility': 'public', 'X-Custom-Header': 'user-setting' };
  const headers=providerRequestHeaders(router,input);
  assert.equal(headers['HTTP-Referer'],undefined);
  assert.equal(headers['http-referer'],input['http-referer']);
  assert.equal(headers['X-OpenRouter-Title'],undefined);
  assert.equal(headers['x-title'], 'Custom Relay');
  assert.equal(headers['X-OpenRouter-Categories'],'programming-app');
  assert.equal(headers['X-OpenRouter-App-Visibility'],undefined);
  assert.equal(headers['x-openrouter-app-visibility'],'public');
  assert.equal(headers['X-Custom-Header'],'user-setting');
  assert.equal(Object.keys(headers).length,6);
});

test('other APIs are told the app by User-Agent only, and Vercel gets its own attribution headers',()=>{
  const agent='BLACKICE (+https://github.com/MoonlightClarity/BLACKICE)';
  assert.deepEqual(providerRequestHeaders(api),{'User-Agent':agent});
  assert.deepEqual(providerRequestHeaders(api,{'user-agent':'mine'}),{'user-agent':'mine'});
  assert.deepEqual(providerRequestHeaders({baseUrl:'https://ai-gateway.vercel.sh/v1'}),
    {'http-referer':'https://github.com/MoonlightClarity/BLACKICE','x-title':'BLACKICE','User-Agent':agent});
  assert.deepEqual(providerRequestHeaders({preset:'compatible',baseUrl:'https://openrouter.ai/api/v1'}),RELAY_OPENROUTER_HEADERS);
});
