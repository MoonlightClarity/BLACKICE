export const nativePromptMarkup = [
  '<form id="next-browser-prompt" class="next-native-auth" aria-labelledby="next-browser-prompt-title" hidden>',
  '<h2 id="next-browser-prompt-title">Website prompt</h2>',
  '<p id="next-browser-prompt-message"></p>',
  '<div class="next-native-auth-fields"><label>Response<input id="next-browser-prompt-text" class="next-field" maxlength="4096" autocomplete="off" aria-describedby="next-browser-prompt-message"></label>',
  '<button id="next-browser-prompt-accept" class="next-primary" type="submit">Accept</button>',
  '<button id="next-browser-prompt-cancel" type="button">Cancel</button></div></form>',
].join('');

export function createNativePromptForm(form, { currentTab, api, refresh, notice }) {
  const field = form.querySelector('#next-browser-prompt-text');
  const message = form.querySelector('#next-browser-prompt-message');
  const accept = form.querySelector('#next-browser-prompt-accept');
  const cancel = form.querySelector('#next-browser-prompt-cancel');
  let displayedId = null, answeredId = null;
  const sending = new Set();
  function pending() {
    const tab = currentTab(), dialog = tab?.pendingInteraction;
    if (dialog?.kind === 'javascript_dialog' && dialog.dialogType === 'prompt' && dialog.status === 'pending'
        && dialog.tabId === tab.tabId && dialog.url === tab.url && dialog.documentId === tab.documentId) return dialog;
    return null;
  }
  function render() {
    const dialog = pending();
    const id = dialog?.id || null;
    form.hidden = !dialog || id === answeredId;
    if (displayedId !== id) {
      displayedId = id;
      field.value = dialog?.defaultPrompt || '';
      message.textContent = dialog?.message || '';
    }
    field.disabled = accept.disabled = cancel.disabled = sending.has(id);
  }
  async function answer(decision) {
    const dialog = pending();
    if (!dialog || displayedId !== dialog.id || answeredId === dialog.id || sending.has(dialog.id)) return;
    sending.add(dialog.id);
    render();
    try {
      await api('/api/browser/action', 'POST', {
        action: 'interaction', browser: 'relay', tabId: dialog.tabId, interactionId: dialog.id,
        expectedUrl: dialog.url, expectedDocumentId: dialog.documentId, decision,
        ...(decision === 'accept' ? { promptText: field.value } : {}),
      }, { deadlineMs: 30000 });
      answeredId = dialog.id;
      render();
      await refresh();
    } catch (cause) {
      if (pending()?.id === dialog.id) notice(cause.message, true);
    } finally {
      sending.delete(dialog.id);
      render();
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); void answer('accept'); });
  cancel.addEventListener('click', () => void answer('dismiss'));
  return { render };
}
