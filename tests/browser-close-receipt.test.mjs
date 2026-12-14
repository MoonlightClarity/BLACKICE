import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BrowserWorkspace, createBrowserToolHandler } from '../lib/browser.mjs';
import { BrowserRouter } from '../desktop/browser-router.mjs';
const call = arguments_ => ({ name: 'relay_browser', arguments: arguments_ });
const json = value => JSON.parse(value.contentItems[0].text);

class Driver extends EventEmitter {
  constructor(count) { super(); this.tabs = new Map(Array.from({ length: count }, (_, i) => ['tab' + i, { tabId: 'tab' + i, url: 'https://example.test/' + i }])); }
  status() { return { available: true, contained: true, activeTab: null, tabs: [...this.tabs.values()].map(tab => ({ ...tab })) }; }
  async perform(args) { if (args.action === 'close') this.tabs.delete(args.tabId); return this.status(); }
  async close() {}
}

for (const [count, listed] of [[4, true], [40, false]]) test(`closing one of ${count} tabs ${listed ? 'still lists the rest' : 'reports a count, not the whole list'}`, async t => {
  const browser = new BrowserWorkspace({ driver: new BrowserRouter({ independent: new Driver(count) }) });
  t.after(() => browser.close());
  const result = json(await createBrowserToolHandler({ browser })(call({ action: 'close', tabId: 'tab0' })));
  assert.equal(result.closeReceipt.verifiedAbsent, true);
  assert.equal(result.tabs?.length, listed ? count - 1 : undefined);
  assert.equal(result.tabCount, listed ? undefined : count - 1);
});
