import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSkillsCatalog } from '../lib/skills-catalog.mjs';
import { skillWithDelivery, skillApplicability } from '../lib/skill-document-metadata.mjs';
import { observeGoalToolOutcome, inFlightEffectSignature } from '../lib/goal-recovery-policy.mjs';

test('everyday phrasing finds software debugging skill instead of SVG assets', async () => {
  const catalog = createSkillsCatalog();
  try {
    const res = await catalog.list({ query: 'my python script crashes find out why', limit: 5 });
    assert.ok(res.entries.length >= 1, 'should return matching skills');
    assert.equal(res.entries[0].id, 'library-software-debugging');
  } finally {
    await catalog.close();
  }
});

test('skillWithDelivery updates or adds delivery frontmatter without altering body', () => {
  const plain = '# Custom Skill\n\nBody text.\n';
  const archived = skillWithDelivery(plain, 'archived');
  assert.equal(skillApplicability(archived).delivery, 'archived');
  assert.match(archived, /# Custom Skill\n\nBody text\./);

  const active = skillWithDelivery(archived, 'on_demand');
  assert.equal(skillApplicability(active).delivery, 'on_demand');
  assert.equal((active.match(/^delivery:/gm) || []).length, 1);
  assert.match(active, /# Custom Skill\n\nBody text\./);
});

test('skillsCatalog.archive and unarchive move skills cleanly between active and archived buckets', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-skill-archive-'));
  const catalog = createSkillsCatalog({ dataDir });
  t.after(async () => {
    await catalog.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const created = await catalog.create({ value: { content: '# Test Archivable Skill\n\nSteps here.\n' } });
  assert.equal(created.delivery, 'on_demand');
  assert.equal(created.loaded, 'available_on_demand');

  const activeBefore = await catalog.list({ source: 'active' });
  assert.ok(activeBefore.entries.some(e => e.id === created.id));
  const archivedBefore = await catalog.list({ source: 'archived' });
  assert.ok(!archivedBefore.entries.some(e => e.id === created.id));

  // Stale revision rejected
  await assert.rejects(
    catalog.archive({ id: created.id, value: { expectedRevision: created.revision + 1 } }),
    /changed/i
  );

  const archived = await catalog.archive({ id: created.id, value: { expectedRevision: created.revision } });
  assert.equal(archived.delivery, 'archived');
  assert.equal(archived.loaded, 'archived');

  const activeAfter = await catalog.list({ source: 'active' });
  assert.ok(!activeAfter.entries.some(e => e.id === created.id));
  const archivedAfter = await catalog.list({ source: 'archived' });
  assert.ok(archivedAfter.entries.some(e => e.id === created.id));

  // Double archive rejected
  await assert.rejects(
    catalog.archive({ id: created.id, value: { expectedRevision: archived.revision } }),
    /already archived/i
  );

  const unarchived = await catalog.unarchive({ id: created.id, value: { expectedRevision: archived.revision } });
  assert.equal(unarchived.delivery, 'on_demand');
  assert.equal(unarchived.loaded, 'available_on_demand');

  const activeRestored = await catalog.list({ source: 'active' });
  assert.ok(activeRestored.entries.some(e => e.id === created.id));
});

test('failed relay_tool_schema call is treated as passive, not an uncertain external effect', () => {
  const call = { callId: 'c1', name: 'relay_tool_schema', arguments: JSON.stringify({ tool: 'relay_browser' }) };
  assert.equal(inFlightEffectSignature(call), null);
  const outcome = observeGoalToolOutcome(call, {
    callId: 'c1',
    success: false,
    contentItems: [{ type: 'inputText', text: JSON.stringify({ error: 'Unknown tool' }) }],
  });
  assert.notEqual(outcome.kind, 'unknown_outcome');
  assert.notEqual(outcome.effectStatus, 'UNKNOWN');
});
