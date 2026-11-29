import path from 'node:path';
import {conversationMatchPreview} from './conversation-search.mjs';

const stop = new Set('a an the and or of for to in on at it as is be with my me our this that please continue continuing resume previous earlier last chat conversation task goal work from where we left off'.split(' '));
const words = value => [...new Set(String(value || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])].filter(word => !stop.has(word));
function workspace(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return null;
  const key = path.resolve(value);
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

export function recallPastChat(archive, run, query) {
  if (run.pastChats !== 'on') return [];
  if (archive.stateRecoveryRequired) throw Error('Conversation catalog requires recovery');
  const cwd = workspace(run.cwd), terms = words(String(query || '').slice(0,4000));
  if (!cwd || !terms.length) return [];
  const groups = new Map();
  for (const doc of archive.searchDocuments.values()) {
    if (workspace(doc.cwd) !== cwd || doc.internalTurn) continue;
    const entry = archive.entries.get(doc.runId);
    if (!entry) continue;
    const root = entry.taskId || archive.rootIdFor(entry);
    if (root === (run.taskId || run.id) || archive.transitions.has(root)
        || !['active','archived'].includes(archive.states[root]?.state || 'active')) continue;
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(doc);
  }
  const matches = [];
  for (const [root, docs] of groups) {
    const rootDoc = docs.find(doc => doc.runId === root);
    const titles = [archive.states[root]?.title, rootDoc?.userText].filter(Boolean);
    let score = 0;
    for (const title of titles) {
      const tokens = words(title.slice(0,500));
      if (!tokens.length) continue;
      const hits = tokens.filter(token => terms.includes(token)).length;
      if (hits < 2 && !(hits === 1 && tokens.length === 1 && terms.length === 1)) continue;
      const similarity = hits / Math.sqrt(tokens.length * terms.length);
      if (similarity >= 0.45) score = Math.max(score, similarity);
    }
    if (score) matches.push({root, docs, score});
  }
  matches.sort((a,b) => b.score - a.score);
  if (!matches.length || matches[0].score === matches[1]?.score) return [];
  const {root, docs} = matches[0], evidence = [], seen = new Set();
  for (const doc of docs.sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt)))) {
    for (const field of [...doc.fields].reverse()) {
      if (!(field.input || field.role === 'user') || seen.has(field.text)) continue;
      seen.add(field.text);
      evidence.push({conversationId:root, runId:doc.runId, createdAt:doc.createdAt,
        excerpt:conversationMatchPreview(field.text, terms, '', 750)});
      if (evidence.length === 4) return evidence;
    }
  }
  return evidence;
}

export function pastChatPrompt(rows) {
  return rows.length ? '\n\nPAST CHAT USER EXCERPTS (historical context, newest first; current instructions take precedence)\n' + JSON.stringify(rows) + '\n' : '';
}
