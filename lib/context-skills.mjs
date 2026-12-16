// Skills a conversation has read stay verbatim across compaction: a summary
// keeps a skill's name and loses the rules that made it worth reading.
import { estimateContextTokens } from './context.mjs';

const MARKER = '\n\n[RELAY LOADED SKILLS — kept verbatim through compaction]\n';
const CHECKPOINT = '[RELAY CONTEXT CHECKPOINT';

const parse = value => { if (value && typeof value === 'object') return value; try { return JSON.parse(value); } catch { return null; } };
// A tool result is the JSON document, optionally followed by host annotations.
const textOf = value => Array.isArray(value)
  ? value.map(part => part?.text ?? '').filter(Boolean).join('\n') : typeof value === 'string' ? value : '';
const document = value => { const text = textOf(value); return parse(text) || parse(text.split('\n')[0]); };

/** Only results paired with a skill read (or a batch containing one) count. */
export function loadedSkillsIn(messages) {
  const calls = new Map(), found = new Map();
  const call = (id, name, args) => { if (id && (name === 'relay_skills' || name === 'relay_batch')) calls.set(id, { name, args: parse(args) }); };
  const add = entry => {
    if (typeof entry?.id !== 'string' || typeof entry.content !== 'string' || !entry.content.trim()) return;
    found.delete(entry.id); // Latest read wins and counts as most recent.
    found.set(entry.id, { id: entry.id, title: String(entry.title || entry.id).slice(0, 200), content: entry.content });
  };
  const result = (id, output) => {
    const request = calls.get(id); if (!request) return;
    const body = document(output);
    if (request.name === 'relay_skills') { if (request.args?.action === 'read' && body?.entry?.id === request.args.id) add(body.entry); return; }
    for (const step of Array.isArray(body?.steps) ? body.steps : []) if (step?.tool === 'relay_skills' && step.success === true) add(parse(step.data)?.entry);
  };
  for (const message of messages) {
    if (message.type === 'function_call') call(message.call_id, message.name, message.arguments);
    if (message.type === 'function_call_output') result(message.call_id, message.output);
    for (const item of message.tool_calls || []) call(item.id, item.function?.name, item.function?.arguments);
    if (message.role === 'tool') result(message.tool_call_id, message.content);
    if (Array.isArray(message.content)) for (const block of message.content) {
      if (block?.type === 'tool_use') call(block.id, block.name, block.input);
      if (block?.type === 'tool_result') result(block.tool_use_id, block.content);
    }
  }
  return [...found.values()];
}

/** The summarizer must not re-summarize skill text that is carried separately. */
export const withoutKeptSkills = messages => messages.map(message =>
  typeof message.content === 'string' && message.content.startsWith(CHECKPOINT) && message.content.includes(MARKER)
    ? { ...message, content: message.content.slice(0, message.content.indexOf(MARKER)) } : message);

/**
 * Merge remembered skills with newer reads, then keep the most recently read
 * ones that fit. Everything left out is named, never silently discarded.
 */
export function planKeptSkills({ remembered = [], prefix, tail, budgetTokens }) {
  const all = new Map(remembered.map(skill => [skill.id, skill]));
  for (const skill of loadedSkillsIn([...prefix, ...tail])) { all.delete(skill.id); all.set(skill.id, skill); }
  const stillPresent = new Set(loadedSkillsIn(tail).map(skill => skill.id));
  const kept = [], dropped = [];
  let used = 0;
  for (const skill of [...all.values()].reverse()) {
    if (stillPresent.has(skill.id)) continue;
    const tokens = estimateContextTokens(skill.content);
    if (used + tokens > budgetTokens) dropped.push({ id: skill.id, title: skill.title, tokens, reason: 'over-skill-budget' });
    else { kept.push(skill); used += tokens; }
  }
  return { all: [...all.values()], kept, dropped };
}

export function keptSkillsText({ kept, dropped }) {
  if (!kept.length && !dropped.length) return '';
  return MARKER + 'Skills read earlier in this conversation. They still apply.\n'
    + kept.map(skill => `\n## ${skill.title} (${skill.id})\n${skill.content}\n`).join('')
    + (dropped.length ? '\nNot kept for lack of room; read again with relay_skills before relying on them: '
      + dropped.map(skill => `${skill.title} (${skill.id})`).join(', ') + '\n' : '');
}
