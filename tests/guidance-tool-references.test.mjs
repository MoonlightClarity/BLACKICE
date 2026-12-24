import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { batchToolForCatalog } from '../lib/tool-batch.mjs';

test('batchToolForCatalog only names attached child tools in its generated description', () => {
  const onlyWorkspace = batchToolForCatalog([
    { name: 'relay_workspace', inputSchema: { properties: { action: { enum: ['read', 'write', 'stat'] } } } },
  ]);
  assert.ok(onlyWorkspace);
  const desc = onlyWorkspace.description;
  for (const unattached of ['relay_files', 'relay_goal', 'relay_agents', 'relay_effects', 'relay_skills', 'relay_page', 'relay_browser']) {
    assert.doesNotMatch(desc, new RegExp(`\\b${unattached}\\b`), `description must not name unattached tool ${unattached}`);
  }
  assert.match(desc, /\brelay_workspace\b/);

  const withGoalAndSkills = batchToolForCatalog([
    { name: 'relay_workspace', inputSchema: { properties: { action: { enum: ['read'] } } } },
    { name: 'relay_goal', inputSchema: { properties: { action: { enum: ['read', 'progress'] } } } },
    { name: 'relay_skills', inputSchema: { properties: { action: { enum: ['search', 'read'] } } } },
  ]);
  assert.match(withGoalAndSkills.description, /\brelay_goal\b/);
  assert.match(withGoalAndSkills.description, /\brelay_skills\b/);
  assert.doesNotMatch(withGoalAndSkills.description, /\brelay_agents\b/);
  assert.doesNotMatch(withGoalAndSkills.description, /\brelay_effects\b/);
  assert.doesNotMatch(withGoalAndSkills.description, /\brelay_files\b/);
});

test('batching guidance in tool-batch and browser-navigation share one consistent rule', async () => {
  const batchDef = batchToolForCatalog([{ name: 'relay_browser' }]);
  const navSkill = await fs.readFile(new URL('../lib/skill-library/browser-navigation.md', import.meta.url), 'utf8');
  assert.match(batchDef.description, /Batch when later inputs are already known or can be bound/i);
  assert.match(navSkill, /batch only when later inputs are already known or can be bound/i);
});
