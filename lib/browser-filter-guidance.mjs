// These are read-only follow-ups to the observation on the requested tab.
// Derive them from the host result in both normal and paged tool delivery.
export function browserFilterGuidance(args, page) {
  if (!['snapshot', 'read'].includes(args.action) || typeof args.query !== 'string' || !args.query.trim() ||
      typeof page?.tabId !== 'string' || page.tabId !== args.tabId ||
      page.protectedContent || page.navigationUnsettled || page.pendingInteraction) return null;

  const frames = Array.isArray(page.frames) ? page.frames : [];
  if (frames.some(frame => frame?.elements?.length)) return null;
  if (frames.some(frame => frame?.text?.trim?.())) {
    if (args.action !== 'snapshot' || frames.some(frame => frame?.matchedPassage?.followingText)) return null;
    return {contextRead: {
      nextCall: {action: 'read', browser: 'relay', tabId: page.tabId, query: args.query},
      hint: 'This snapshot returned matching text only. For a value or passage beside that text, use the contextual read on this tab.'
    }};
  }

  const incompleteCapture = !frames.length || page.frameErrors?.length || frames.some(frame => {
    // A hidden embedded frame deliberately has no readyState.
    const skippedHiddenFrame = frame?.readyState === undefined && frame?.observation === 'not-rendered' &&
      frame?.embeddingVisibility?.state === 'hidden';
    return frame?.truncated || !skippedHiddenFrame && frame?.readyState !== 'complete';
  });
  return {filterRecovery: {
    reason: incompleteCapture ? 'capture-unknown' : 'no-filter-match',
    nextCall: {action: 'snapshot', browser: 'relay', tabId: page.tabId},
    hint: (incompleteCapture ? 'The capture was incomplete; the match is unknown. ' : 'No controls or text matched the query in this capture. ') +
      'This does not show the page is empty. Take an unfiltered snapshot of this same tab before concluding the content is absent. Do not repeat any prior input.'
  }};
}
