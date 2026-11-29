const textItem = text => ({type: 'inputText', text});

// This formats only the value sent to the model, after the action has committed.
// The engine still binds telemetry and the next operation to the complete state.
export async function directoryResultItems({directory, state, call, args, externalContextStore}) {
  const fullText = JSON.stringify(state);
  const full = [textItem(fullText)];
  if (!externalContextStore) return full;

  if (state.receipts.length > 256) {
    if (args.action !== 'read') return [textItem(JSON.stringify(directory.promptView()))];
    const archived = await externalContextStore.archiveResult(call, {success: true, contentItems: full});
    if (archived.contentItems[0]?.text === fullText || args.id) return archived.contentItems;
    return [...archived.contentItems, textItem(JSON.stringify(directory.promptView()))];
  }

  if (args.action === 'read' || Buffer.byteLength(fullText) <= externalContextStore.thresholdBytes) return full;

  const cited = new Set(args.receipts || []);
  const recentStart = state.receipts.length - 8;
  const receipts = state.receipts.filter((receipt, index) =>
    index >= recentStart || receipt.state !== 'returned' || receipt.success !== true || cited.has(receipt.id));
  const omitted = state.receipts.length - receipts.length;
  if (!omitted) return full;

  const view = {...state, receipts, deferredReceiptCount: omitted};
  if (Buffer.byteLength(JSON.stringify(view)) > Buffer.byteLength(fullText) * 0.75) return full;
  // Keep the exact mutation revision recoverable even after later actions
  // advance the live ledger. An archive failure cannot undo this mutation.
  try {
    const saved = await externalContextStore.save(fullText, call.name);
    externalContextStore.exposeResultReference(saved.reference, call.name);
    view.fullReceiptArchive = {...saved, tool: 'relay_context_page',
      retrieval: 'Old successful receipt rows are omitted. Read or search this reference for the exact complete Directory state at this revision.'};
  } catch {
    return full;
  }
  return [textItem(JSON.stringify(view))];
}
