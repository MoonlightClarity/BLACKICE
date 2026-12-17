import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = path => readFile(new URL('../public/next/' + path, import.meta.url), 'utf8');

test('Ask about this page hands the current page to a new, unsent chat draft', async () => {
  const browser = await source('workspaces/browser-native.mjs');
  assert.match(browser, /id="next-browser-ask"[^>]*>Ask about this page/);
  assert.match(browser, /onNavigate\?\.\('chat',\{draftText:/);
  const app = await source('app.mjs');
  // The shell may hand the draft over with the analysis request attached.
  assert.match(app, /startWithDraft\?\.\(draftText[,)]/);
  const chat = await source('chat/chat.mjs');
  assert.match(chat, /startWithDraft\(text[^)]*\)\{[^}]*state\.pending/);
  assert.doesNotMatch(chat.slice(chat.indexOf('startWithDraft(text)'), chat.indexOf('openConversationId(id)')), /send|submit/i);
});
