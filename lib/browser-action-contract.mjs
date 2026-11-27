// Pure browser input rules shared by model admission and the workspace.
// These checks run before an observation is reserved or a native driver is entered.
import { normalizeBrowserAddress } from '../public/browser-address.mjs';
import { preparePressRequest, keyboardModifiers, browserPressKeySchema, browserKeyboardModifiersSchema, browserPressArgumentsSchema } from './browser-key-contract.mjs';

const invalid = message => Object.assign(new Error(message), {
  code: 'BROWSER_VALIDATION', actionDispatched: false, inputDispatched: false, stage: 'validation',
});
const identityActions = new Set(['type', 'press', 'click', 'hover', 'fill', 'select', 'upload', 'interaction', 'take_ownership', 'transfer_ownership', 'debug_reset', 'stop', 'scroll', 'screenshot', 'read']);

export function validateBrowserFillRequest(args) {
  if (typeof args.text !== 'string' || args.value !== undefined)
    throw invalid('Fill requires an explicit text string and does not accept value. Use text:"" to intentionally clear a field; value is only for select.');
  return args.text;
}

export function validateBrowserActionArguments(args) {
  if (args.action === 'fill') validateBrowserFillRequest(args);
  if (typeof args.text === 'string' && args.text.length > 50000) throw invalid('Text is too long.');
  if (args.action === 'type' && (typeof args.text !== 'string' || !args.text.length || args.text.length > 16384 || typeof args.tabId !== 'string' || !args.tabId || args.browser !== 'relay'))
    throw invalid('Type 1–16384 characters into an explicitly selected contained browser tab.');
  // Navigation and waiting discard carried input identity in the workspace.
  if (!['navigate', 'wait'].includes(args.action) && (args.action === 'type' || args.expectedDocumentId !== undefined || args.expectedUrl !== undefined)) {
    if (!identityActions.has(args.action))
      throw invalid('The ' + args.action + ' action does not accept expectedDocumentId or expectedUrl. Omit both fields for this action.');
    if (typeof args.expectedDocumentId !== 'string' || !args.expectedDocumentId || args.expectedDocumentId.length > 200 || typeof args.expectedUrl !== 'string' || !args.expectedUrl || args.expectedUrl.length > 20000)
      throw invalid('Page input requires the current observed document identity and URL.');
    try { normalizeBrowserAddress(args.expectedUrl); } catch (error) { throw invalid(error.message); }
  }
  if (args.modifiers !== undefined) {
    if (args.action !== 'press') throw invalid('Use supported modifiers with a page key.');
    try { keyboardModifiers(args.modifiers); } catch { throw invalid('Use supported modifiers with a page key.'); }
  }
  if (args.action === 'press') {
    if (typeof args.key !== 'string') throw invalid('Press requires an explicit supported key string.');
    preparePressRequest(args);
  }
}

export function browserActionInputSchema(schema) {
  const action = name => ({ type: 'string', const: name });
  const otherActions = schema.properties.action.enum.filter(name => !['fill', 'type', 'press'].includes(name));
  return { ...schema, properties: { ...schema.properties,
    key: { ...schema.properties.key, ...browserPressKeySchema },
    modifiers: { ...schema.properties.modifiers, ...browserKeyboardModifiersSchema },
  }, oneOf: [
    { type: 'object', properties: { action: action('fill'), text: { type: 'string', maxLength: 50000 }, value: { type: 'string', maxLength: 50000 } },
      required: ['action'],
      // Preserve the existing value-only compatibility spelling; canonical calls use text.
      oneOf: [{ required: ['text'] }, { required: ['value'] }] },
    { type: 'object', properties: { action: action('type'), text: { type: 'string', minLength: 1, maxLength: 16384 },
      expectedDocumentId: { type: 'string', minLength: 1, maxLength: 200 }, expectedUrl: { type: 'string', minLength: 1, maxLength: 20000 } },
      required: ['action', 'text', 'expectedDocumentId', 'expectedUrl'] },
    { ...browserPressArgumentsSchema, properties: { action: action('press') }, required: ['action', 'key'] },
    { type: 'object', properties: { action: { type: 'string', enum: otherActions } }, required: ['action'] },
  ] };
}
