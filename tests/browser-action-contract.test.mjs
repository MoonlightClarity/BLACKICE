import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_ACTIONS, BROWSER_TOOL, normalizeBrowserFillRequest } from '../lib/browser.mjs';
import { validateBrowserActionArguments, BROWSER_DEPENDENT_ACTIONS } from '../lib/browser-action-contract.mjs';
import { DirectExecutionAPI, validDirectArguments } from '../lib/direct-execution-api.mjs';
import { tmpdir } from 'node:os';

const identity = { expectedUrl: 'https://example.test/form', expectedDocumentId: 'document:1' };

test('advertised field inputs and pure admission agree on actionable and invalid requests', () => {
  const cases = [
    [{ action: 'fill', text: '' }, true],
    [{ action: 'fill', text: 'replacement' }, true],
    [{ action: 'fill', value: 'legacy replacement' }, true],
    [{ action: 'fill' }, false],
    [{ action: 'fill', text: null }, false],
    [{ action: 'fill', text: 'one', value: 'two' }, false],
    [{ action: 'fill', text: 'x'.repeat(50001) }, false],
    [{ action: 'type', text: 'typed', ...identity }, true],
    [{ action: 'type', text: 'x'.repeat(16384), ...identity }, true],
    [{ action: 'type', text: '', ...identity }, false],
    [{ action: 'type', text: 'typed' }, false],
    [{ action: 'type', text: 'typed', expectedUrl: identity.expectedUrl }, false],
    [{ action: 'type', text: 'typed', expectedDocumentId: identity.expectedDocumentId }, false],
    [{ action: 'type', text: 'x'.repeat(16385), ...identity }, false],
    [{ action: 'press', key: 'Enter' }, true],
    [{ action: 'press', key: 'a' }, true],
    [{ action: 'press', key: 'a', modifiers: ['Meta', 'Shift'] }, true],
    [{ action: 'press', key: 'Ctrl+A' }, true],
    [{ action: 'press', key: 'Shift+Tab', modifiers: [] }, true],
    [{ action: 'press', key: 'Enter', modifiers: ['Alt', 'Control', 'Meta', 'Shift'] }, true],
    [{ action: 'press', key: 'c', modifiers: ['Control'] }, false],
    [{ action: 'press', key: 'Ctrl+A', modifiers: ['Control'] }, false],
    [{ action: 'press', key: 'Enter', modifiers: ['Shift', 'Shift'] }, false],
    [{ action: 'press', key: 'Enter', modifiers: 'Shift' }, false],
    [{ action: 'press', key: 'UnsupportedKey' }, false],
    [{ action: 'press', key: 'more than one character' }, false],
    [{ action: 'press', key: 1 }, false],
    [{ action: 'press' }, false],
  ];
  for (const [input, accepted] of cases) {
    const request = { browser: 'relay', tabId: 'one', ...input };
    assert.equal(validDirectArguments({...request,observationMode:'initial'}, BROWSER_TOOL.inputSchema), accepted,
      'Published schema: ' + JSON.stringify(input).slice(0, 180));
    const validate = () => validateBrowserActionArguments(normalizeBrowserFillRequest(request));
    if (accepted) assert.doesNotThrow(validate);
    else assert.throws(validate, { code: 'BROWSER_VALIDATION', actionDispatched: false, inputDispatched: false });
  }
});

test('action-specific input branches retain every unrelated browser action', () => {
  for (const action of BROWSER_ACTIONS.filter(action => !['fill', 'type', 'press'].includes(action))) {
    const dependent=BROWSER_DEPENDENT_ACTIONS.includes(action);
    const request=action==='handoff'?{action,tabId:'one',...identity}:action==='recording'?{action,operation:'status'}:action==='vision'?{action,operation:'state',visionId:'vis_1'}:dependent?{action,tabId:'one',observationMode:'initial',...(action==='navigate'?{url:identity.expectedUrl}:action==='upload'?{paths:['C:\\resume.pdf'],ref:'file-input'}:['click','hover'].includes(action)?{ref:'observed-control'}:{})}:{action};
    if(action==='interaction')Object.assign(request,{
      browser:'relay',...identity,interactionId:'browser_input_00000000-0000-4000-8000-000000000001',decision:'dismiss',
    });
    assert.equal(validDirectArguments(request, BROWSER_TOOL.inputSchema), true, action);
    if(dependent)assert.equal(validDirectArguments({action},BROWSER_TOOL.inputSchema),false,action+' requires an explicit lifecycle basis');
  }
  assert.equal(validDirectArguments({ action: 'recording' }, BROWSER_TOOL.inputSchema), false, 'Recording requires an explicit operation');
  assert.equal(validDirectArguments({ action: 'vision' }, BROWSER_TOOL.inputSchema), false, 'Vision requires an explicit operation');
  assert.equal(validDirectArguments({ action: 'imaginary-action' }, BROWSER_TOOL.inputSchema), false);
});

test('direct browser actions share field contracts while retaining connector limits', () => {
  // Constructing the catalog reads no profile and starts no work.
  const api = new DirectExecutionAPI({ dataDir: tmpdir(), allowedRoot: tmpdir() });
  const tools = api.tools();
  const direct = tools.find(tool => tool.name === 'blackice_browser_action').inputSchema;
  const request = input => ({ requestId: 'contract-fixture', browser: 'relay', tabId: 'one',
    conversationId: 'fixture-conversation', ...input });
  for (const input of [
    { action: 'fill', text: '' }, { action: 'fill', value: 'legacy replacement' },
    { action: 'type', text: 'typed', ...identity },
    { action: 'press', key: 'Enter' }, { action: 'press', key: 'Ctrl+A' },
    { action: 'press', key: 'a', modifiers: ['Meta', 'Shift'] },
    { action: 'navigate', url: 'https://example.test/next' },
  ]) assert.equal(validDirectArguments(request(input), direct), true);
  for (const input of [
    { action: 'fill' }, { action: 'fill', text: 'one', value: 'two' },
    { action: 'fill', text: 'x'.repeat(16385) },
    { action: 'type', text: 'typed' },
    { action: 'press', key: 'UnsupportedKey' },
    { action: 'press', key: 'c', modifiers: ['Control'] },
    { action: 'press', key: 'Control' + ' '.repeat(40) + '+A' },
    { action: 'snapshot' }, { action: 'upload' },
  ]) assert.equal(validDirectArguments(request(input), direct), false);
  assert.equal(direct.properties.key.maxLength, 40, 'Connector transport bounds remain effective');
  assert.equal(validDirectArguments({ action: 'fill', text: '' }, direct), false, 'requestId remains required');
  const read = tools.find(tool => tool.name === 'blackice_browser_read').inputSchema;
  const recordingRead = input => ({ requestId: 'contract-recording-read', action: 'recording', ...input });
  for (const input of [
    { operation: 'status' },
    { operation: 'events', recordingId: 'contract-recording' },
    { operation: 'frame', recordingId: 'contract-recording', atMs: 0 },
  ]) assert.equal(validDirectArguments(recordingRead(input), read), true, 'Read-only recording: ' + input.operation);
  for (const input of [
    { operation: 'start', tabId: 'one', durationMs: 30000 },
    { operation: 'stop', recordingId: 'contract-recording' },
    { operation: 'delete', recordingId: 'contract-recording' },
  ]) {
    assert.equal(validDirectArguments(recordingRead(input), direct), true, 'Valid recording mutation: ' + input.operation);
    assert.equal(validDirectArguments(recordingRead(input), read), false, 'Read-only recording rejects: ' + input.operation);
  }
  assert.equal(validDirectArguments({ requestId: 'contract-read', action: 'snapshot', tabId: 'one' }, read), true);
});

test('pure contract retains paired identity checks and navigation carry-forward behavior', () => {
  for (const action of ['fill', 'press', 'type']) {
    const request = { action, browser: 'relay', tabId: 'one', text: 'value', key: 'Enter', ...identity };
    assert.doesNotThrow(() => validateBrowserActionArguments(request));
    assert.throws(() => validateBrowserActionArguments({ ...request, expectedDocumentId: '' }), {
      code: 'BROWSER_VALIDATION', actionDispatched: false, inputDispatched: false,
    });
  }
  for (const action of ['navigate', 'wait'])
    assert.doesNotThrow(() => validateBrowserActionArguments({ action, expectedUrl: 'carried-old-value' }));
});

test('direct history-navigation schema rejects identities that native admission cannot accept',()=>{
  const schema=new DirectExecutionAPI({dataDir:tmpdir(),allowedRoot:tmpdir()}).tools()
    .find(tool=>tool.name==='blackice_browser_action').inputSchema;
  for(const action of ['back','forward','reload']){
    const args={requestId:'direct-history-contract',conversationId:'contract-conversation',browser:'relay',tabId:'one',action};
    assert.equal(validDirectArguments(args,schema),true,action);
    assert.doesNotThrow(()=>validateBrowserActionArguments({action,browser:'relay',tabId:'one'}));
    for(const fields of [{expectedUrl:identity.expectedUrl},{expectedDocumentId:identity.expectedDocumentId},identity]){
      assert.equal(validDirectArguments({...args,...fields},schema),false,action+' rejects unsupported identity');
      assert.throws(()=>validateBrowserActionArguments({action,browser:'relay',tabId:'one',...fields}),
        {code:'BROWSER_VALIDATION',actionDispatched:false,inputDispatched:false});
    }
  }
});
