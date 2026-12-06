import { pipeline } from 'node:stream/promises';

// Preserve the JSON representation without allocating one string for the entire transcript.
function* familyJson(family) {
  let separator = '{';
  for (const [key, value] of Object.entries(family)) {
    if (key === 'runs') {
      yield separator + '"runs":[';
      for (let i = 0; i < value.length; i++) {
        if (i) yield ',';
        yield JSON.stringify(value[i]) ?? 'null';
      }
      yield ']';
    } else {
      const field = JSON.stringify({[key]: value}).slice(1, -1);
      if (!field) continue;
      yield separator + field;
    }
    separator = ',';
  }
  yield '}';
}

export async function sendConversationFamily(res, conversations, id) {
  const controller = new AbortController();
  const onClose = () => { if (!res.writableFinished) controller.abort(); };
  res.once('close', onClose);
  try {
    if (res.destroyed) return;
    const family = await conversations.family(id, {displayOnly: true, signal: controller.signal});
    controller.signal.throwIfAborted();
    res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    await pipeline(familyJson(family), res);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    res.off('close', onClose);
  }
}
