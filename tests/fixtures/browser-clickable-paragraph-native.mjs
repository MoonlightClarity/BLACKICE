import assert from 'node:assert/strict';

export const clickableParagraphHTML = `<!doctype html>
  <dialog aria-label="Notice">
    <p>Passive paragraph</p>
    <p id="help">Help</p>
    <footer><p id="dismiss" style="cursor:pointer">Close</p></footer>
  </dialog>
  <section style="cursor:pointer"><p>Inherited cursor prose</p><div></div></section>
  <script>
    window.helpClicks = 0;
    window.closedCount = 0;
    document.querySelector('dialog').showModal();
    document.querySelector('#help').onclick = () => window.helpClicks++;
    document.querySelector('footer').addEventListener('click', event => {
      if (event.target.closest('#dismiss')) {
        window.closedCount++;
        document.querySelector('dialog').close();
      }
    });
  </script>`;

export async function checkClickableParagraph(driver, tab, owner, url) {
  const tabId = tab.id, wc = tab.window.webContents;
  const perform = args => driver.perform(args, { owner });
  await perform({ action: 'navigate', tabId, url });
  const elements = snapshot => snapshot.frames.flatMap(frame => frame.elements);
  const snap = await perform({ action: 'snapshot', tabId });
  const read = await perform({ action: 'read', tabId, query: 'Close' });
  const control = elements(snap).find(item => item.name === 'Close');
  assert.ok(control?.ref, 'The delegated Close paragraph must have a semantic reference.');
  assert.equal(elements(read).find(item => item.name === 'Close')?.ref, control.ref);
  assert.equal(elements(snap).some(item => item.name === 'Passive paragraph'), false);
  assert.equal(elements(snap).some(item => item.name === 'Inherited cursor prose'), false);
  const direct = elements(snap).find(item => item.name === 'Help');
  assert.ok(direct?.ref);
  const click = (ref, snapshot = snap) => perform({ action: 'click', tabId, ref, expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId });
  await click(direct.ref);
  assert.equal(await wc.executeJavaScript('window.helpClicks'), 1);
  await wc.executeJavaScript("document.querySelector('#dismiss').style.cursor = 'auto'");
  await assert.rejects(click(control.ref), error => error.code === 'BROWSER_REF_STALE' && error.actionDispatched === false);
  assert.equal(await wc.executeJavaScript('window.closedCount'), 0);
  await wc.executeJavaScript("document.querySelector('#dismiss').style.cursor = 'pointer'");
  const refreshed = await perform({ action: 'snapshot', tabId, query: 'Close' });
  const fresh = elements(refreshed).find(item => item.name === 'Close');
  await click(fresh.ref, refreshed);
  assert.deepEqual(await wc.executeJavaScript('({count:closedCount, open:document.querySelector("dialog").open})'), { count:1, open:false });
}
