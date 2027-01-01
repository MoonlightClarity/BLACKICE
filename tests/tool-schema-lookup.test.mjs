import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_TOOL, createBrowserToolHandler } from '../lib/browser.mjs';
import { actionContract, closestShapeAdvice, createToolSchemaHandler, hasCallShapes, TOOL_SCHEMA_TOOL } from '../lib/tool-schema-lookup.mjs';

const look = async args => {
  const result = await createToolSchemaHandler(() => [BROWSER_TOOL, TOOL_SCHEMA_TOOL])({ name: TOOL_SCHEMA_TOOL.name, arguments: args });
  return { result, text: result.contentItems[0].text, value: JSON.parse(result.contentItems[0].text) };
};

test('one action of a large tool is read on its own', async () => {
  assert.equal(hasCallShapes(BROWSER_TOOL), true);
  const { value, text } = await look({ tool: 'relay_browser', action: 'click' });
  assert.ok(value.shapes.some(shape => shape.required.includes('ref')));
  assert.ok(value.shapes.some(shape => shape.required.includes('locator')));
  assert.ok(text.length < JSON.stringify(BROWSER_TOOL.inputSchema).length / 10, String(text.length));
  assert.ok((await look({ tool: 'relay_browser' })).value.actions.includes('fill'));
  assert.equal((await look({ tool: 'relay_browser', action: 'uncheck' })).value.code, 'TOOL_ACTION_INVALID');
  assert.equal((await look({ tool: 'relay_missing' })).value.code, 'TOOL_NOT_ATTACHED');
});

test('actions are found by everyday words', async () => {
  for (const [query, action] of [['uncheck a filter', 'click'], ['type text into a field', 'type'], ['choose a file to upload', 'upload'], ['scroll down', 'scroll']])
    assert.equal((await look({ query })).value.matches[0].action, action, query);
});

test('a rejected call is told what to change, using only names the schema declares', () => {
  const advice = args => closestShapeAdvice(BROWSER_TOOL, args);
  assert.match(advice({ action: 'click', ref: 'e1', x: 1, tabId: 't', observationReceipt: 'o' }), /remove x\./);
  assert.match(advice({ action: 'click', ref: 'e1', tabId: 't', observationReceipt: 'o', observationMode: 'initial' }), /remove observationReceipt/);
  assert.match(advice({ action: 'click', ref: 'e1' }), /add tabId/);
  const unknown = advice({ action: 'click', ref: 'e1', tabId: 't', 'private words': 1 });
  assert.match(unknown, /remove 1 field this tool does not have/);
  assert.doesNotMatch(unknown, /private words/);
  assert.equal(advice({ action: 'click', ref: 'e1', tabId: 't' }), '');
  assert.equal(advice({ action: 'nothing' }), '');
});

test('a direct browser rejection carries the corrected shape', async () => {
  const handle = createBrowserToolHandler({ browser: { status: () => ({ enabled: true, available: true, tabs: [] }) } });
  const result = await handle({ name: 'relay_browser', arguments: { action: 'fill', tabId: 't' } });
  assert.equal(result.success, false);
  assert.match(JSON.parse(result.contentItems[0].text).expected, /add one of/);
});

test('every attached action of the browser tool can be looked up', () => {
  for (const action of BROWSER_TOOL.inputSchema.properties.action.enum) assert.ok(actionContract(BROWSER_TOOL, action).shapes.length, action);
});

test('relay_tool_schema uses canonical dynamic tool format', () => {
  assert.equal(TOOL_SCHEMA_TOOL.type, 'function');
  assert.equal(TOOL_SCHEMA_TOOL.name, 'relay_tool_schema');
});
