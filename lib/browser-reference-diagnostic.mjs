// Stable host import surface; the pure diagnostic contract is shared with saved Chat.
export {
  browserBindingReasons, browserBindingNumbers, browserBindingEvents, browserBindingFlags,
  browserControlBindingCauses, browserControlBindingPhases, browserControlBindingMismatchFlags,
  projectBrowserControlBinding, projectBrowserReferenceDiagnostic, projectPointerEvidence,
  projectBrowserFailureFacts, projectBrowserFailureDiagnostic,
  browserValidationDiagnostic, projectBrowserValidationDiagnostic,
} from '../public/next/chat/browser-failure-diagnostic.mjs';
