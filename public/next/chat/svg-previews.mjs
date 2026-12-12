import { writeClipboard, clipboardFailureMessage } from '../../clipboard.mjs';

// Bind only generated Chat preview controls, never source-provided markup.
export function bindChatSvgPreviews(body, { copy = writeClipboard } = {}) {
  for (const figure of body.querySelectorAll('.chat-svg-preview')) {
    const image = figure.querySelector('img'), details = figure.querySelector('.chat-svg-source');
    const button = details?.querySelector('[data-copy-svg]'), source = details?.querySelector('pre > code');
    if (!image || !details || !button || !source) continue;
    const status = body.ownerDocument.createElement('span');
    status.className = 'chat-svg-copy-status'; status.setAttribute('role', 'status');
    button.after(status);
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true; status.textContent = '';
      try { await copy(source.textContent); status.textContent = 'Copied SVG source.'; }
      catch (error) { status.textContent = clipboardFailureMessage(error); }
      finally { button.disabled = false; }
    });
    const fallback = () => { image.hidden = true; details.open = true; status.textContent = 'Preview unavailable. SVG source is shown below.'; };
    image.addEventListener('error', fallback, { once: true });
    if (image.complete && !image.naturalWidth) fallback();
  }
}

export function bindChatCodeBlocks(body, { copy = writeClipboard } = {}) {
  const doc = body.ownerDocument;
  for (const pre of [...body.querySelectorAll('pre')]) {
    if (pre.closest('.chat-svg-source') || pre.parentElement?.classList?.contains('chat-code-block')) continue;
    const code = pre.querySelector('code');
    if (!code) continue;
    const language = code.getAttribute('data-language') || 'code';
    const wrapper = doc.createElement('div');
    wrapper.className = 'chat-code-block';
    const head = doc.createElement('div');
    head.className = 'chat-code-head';
    const lang = doc.createElement('span');
    lang.textContent = language;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'button subtle chat-code-copy';
    button.textContent = 'Copy';
    let timer = null;
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true;
      clearTimeout(timer);
      try {
        await copy(code.textContent);
        button.textContent = 'Copied';
      } catch (error) {
        button.textContent = 'Copy failed';
        button.title = clipboardFailureMessage(error);
      } finally {
        button.disabled = false;
        timer = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
      }
    });
    head.append(lang, button);
    pre.replaceWith(wrapper);
    wrapper.append(head, pre);
  }
}
