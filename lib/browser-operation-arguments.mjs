import {normalizeBrowserPressRequest} from './browser-key-contract.mjs';

/** Canonicalize only unambiguous legacy browser input forms.
 * A key-only browser request or action:"key" with a nonempty key means the
 * existing native press operation; a value-only fill means text replacement.
 * Snapshot view:"text" is the default view; key aliases retain one operation identity.
 * All page, focus, document and observation guards still run for that action.
 * Leave conflicting or nonstring inputs invalid, and never mutate the source.
 *
 * This shared boundary also defines in-flight and unknown-effect identities,
 * so an alias cannot evade a previous uncertain effect or dispatch twice.
 */
export function normalizeBrowserFillRequest(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  let normalized = (args.action === 'key' || args.action === undefined)
    && typeof args.key === 'string' && args.key.length > 0
    && typeof args.tabId === 'string' && args.tabId.length > 0
    && typeof args.expectedUrl === 'string' && args.expectedUrl.length > 0
    && typeof args.expectedDocumentId === 'string' && args.expectedDocumentId.length > 0
      ? { ...args, action: 'press' } : args;
  normalized=normalizeBrowserPressRequest(normalized);
  if(normalized.action==='snapshot'&&normalized.view==='text'){
    const {view,...snapshot}=normalized;return snapshot;
  }
  if (normalized.action !== 'fill' || normalized.text !== undefined
      || typeof normalized.value !== 'string') return normalized;
  const { value, ...rest } = normalized;
  return { ...rest, text: value };
}
