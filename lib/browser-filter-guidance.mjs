export function incompleteBrowserTextCapture(page) {
  const frames = Array.isArray(page?.frames) ? page.frames : [];
  return Boolean(page?.frameCoverage?.skippedByTimeLimit || page?.frameCoverage?.skippedByFrameLimit ||
    !frames.length || page.frameErrors?.length || frames.some(frame => {
      const skippedHiddenFrame = frame?.readyState === undefined && frame?.observation === 'not-rendered' &&
        frame?.embeddingVisibility?.state === 'hidden';
      return frame?.truncated || !skippedHiddenFrame && frame?.readyState !== 'complete';
    }));
}

// These are read-only follow-ups to the observation on the requested tab.
// Derive them from the host result in both normal and paged tool delivery.
export function browserFilterGuidance(args, page) {
  if (!['snapshot', 'read'].includes(args.action) || typeof args.query !== 'string' || !args.query.trim() ||
      typeof page?.tabId !== 'string' || page.tabId !== args.tabId ||
      page.protectedContent || page.navigationUnsettled || page.pendingInteraction) return null;

  const frames = Array.isArray(page.frames) ? page.frames : [];
  const coverage = page.frameCoverage;
  if (coverage) {
    const {totalFrames, skippedByTimeLimit, skippedByFrameLimit} = coverage;
    const skipped = skippedByTimeLimit + skippedByFrameLimit;
    if ([totalFrames, skippedByTimeLimit, skippedByFrameLimit].every(value => Number.isSafeInteger(value) && value >= 0) &&
        skipped > 0 && skipped <= totalFrames) {
      return {filterRecovery: {
        reason: 'partial-frame-coverage', frameCoverage: {totalFrames, skippedByTimeLimit, skippedByFrameLimit},
        ...(skippedByTimeLimit ? {nextCall: {action: 'snapshot', browser: 'relay', tabId: page.tabId}} : {}),
        hint: 'Only inspected frames can contribute matches.' +
          (skippedByTimeLimit ? ' Additional frames exceeded this read’s time allowance. For missing controls, take an unfiltered snapshot on this tab.' : '') +
          (skippedByFrameLimit ? ' Frames beyond the per-read frame limit were not inspected.' : '')
      }};
    }
  }
  if (frames.some(frame => frame?.elements?.length)) return null;
  if (frames.some(frame => frame?.text?.trim?.())) {
    if (args.action !== 'snapshot' || frames.some(frame => frame?.matchedPassage?.followingText)) return null;
    return {contextRead: {
      nextCall: {action: 'read', browser: 'relay', tabId: page.tabId, query: args.query},
      hint: 'This snapshot returned matching text only. For a value or passage beside that text, use the contextual read on this tab.'
    }};
  }

  const incompleteCapture = incompleteBrowserTextCapture(page);
  return {filterRecovery: {
    reason: incompleteCapture ? 'capture-unknown' : 'no-filter-match',
    nextCall: {action: 'snapshot', browser: 'relay', tabId: page.tabId},
    hint: (incompleteCapture ? 'The capture was incomplete; the match is unknown. ' : 'No controls or text matched the query in this capture. ') +
      'This does not show the page is empty. Take an unfiltered snapshot of this same tab before concluding the content is absent. Do not repeat any prior input.' +
      (frames.some(frame => frame?.truncated) ? ' For the rest of the main document text, use read with after:0 and then textPage.nextAfter.' : '')
  }};
}
