import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBrowserAddress } from '../public/browser-address.mjs';
import { normalizeBrowserPersonalAddress } from '../public/browser-personal-address.mjs';

test('human address bar searches phrases and ordinary single words with the chosen engine', () => {
  assert.equal(normalizeBrowserPersonalAddress('weather tomorrow'), 'https://www.google.com/search?q=weather%20tomorrow');
  assert.equal(normalizeBrowserPersonalAddress('BLACKICE'), 'https://www.google.com/search?q=BLACKICE');
  assert.equal(normalizeBrowserPersonalAddress('node.js tutorial', 'duckduckgo'), 'https://duckduckgo.com/?q=node.js%20tutorial');
  assert.equal(normalizeBrowserPersonalAddress('C++ & maps', 'bing'), 'https://www.bing.com/search?q=C%2B%2B%20%26%20maps');
  assert.equal(normalizeBrowserPersonalAddress('? example.com'), 'https://www.google.com/search?q=example.com');
});

test('human address bar preserves exact URL, local-host, IPv6, file and explicit scheme behavior', () => {
  for (const input of ['example.com/path', 'www.linkedin.comm', 'example.test/with a space', 'localhost:3000/a', 'localhost',
    '[::1]:8080/a', '//example.test/a', 'https://example.test/?q=a#b', 'file:///C:/Documents/a.html', 'about:blank', 'custom:open']) {
    assert.equal(normalizeBrowserPersonalAddress(input, 'bing'), normalizeBrowserAddress(input), input);
  }
});

test('invalid explicit addresses remain errors and empty input does not silently search', () => {
  for (const input of ['', '  ', null, 123, {}, 'https://', 'example.test:70000']) assert.throws(() => normalizeBrowserPersonalAddress(input), TypeError, String(input));
});

test('personal search does not change the strict address contract used by agents', () => {
  assert.throws(() => normalizeBrowserAddress('not a url'), TypeError);
  assert.equal(normalizeBrowserPersonalAddress('not a url'), 'https://www.google.com/search?q=not%20a%20url');
  assert.equal(normalizeBrowserPersonalAddress('weather', 'unknown'), 'https://www.google.com/search?q=weather');
});
