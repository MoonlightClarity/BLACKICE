// Historical Antigravity sessions retain their original provider and model identity.
export const GOOGLE_ACCOUNT = 'google-account';
const prefix = 'google_account_';
const threadPattern = /^google_account_([a-z0-9._-]+)_([0-9a-f-]{36})$/i;

export function savedGoogleModel(threadId) {
  if (!threadId?.startsWith(prefix)) return undefined;
  const match = threadPattern.exec(threadId);
  if (!match) throw Error('Invalid Google account conversation ID.');
  return GOOGLE_ACCOUNT + '::' + match[1];
}
