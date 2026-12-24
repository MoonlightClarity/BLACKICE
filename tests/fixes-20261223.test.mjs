import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSkillsCatalog } from '../lib/skills-catalog.mjs';
import { skillWithDelivery, skillApplicability, stripArchivedDeliveryFrontmatter } from '../lib/skill-document-metadata.mjs';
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

test('skillWithDelivery rejects archived and stripArchivedDeliveryFrontmatter cleans legacy headers', () => {
  const plain = '# Custom Skill\n\nBody text.\n';
  assert.throws(() => skillWithDelivery(plain, 'archived'), /Unsupported skill delivery mode/i);
  const auto = skillWithDelivery(plain, 'auto');
  assert.equal(skillApplicability(auto).delivery, 'auto');
  assert.match(auto, /# Custom Skill\n\nBody text\./);

  const legacyOnly = '---\ndelivery: archived\n---\n# Legacy Skill\n\nBody.\n';
  assert.equal(stripArchivedDeliveryFrontmatter(legacyOnly), '# Legacy Skill\n\nBody.\n');

  const legacyMixed = '---\nname: foo\ndelivery: archived\n---\n# Legacy Mixed\n\nBody.\n';
  assert.equal(stripArchivedDeliveryFrontmatter(legacyMixed), '---\nname: foo\n---\n# Legacy Mixed\n\nBody.\n');
});

test('skillsCatalog.archive and unarchive use dedicated archive state without mutating skill text or delivery', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-skill-archive-'));
  const catalog = createSkillsCatalog({ dataDir });
  t.after(async () => {
    await catalog.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const originalContent = '---\ndelivery: auto\n---\n# Test Archivable Skill\n\nSteps here.\n';
  const created = await catalog.create({ value: { content: originalContent } });
  assert.equal(created.delivery, 'auto');
  assert.equal(created.loaded, 'available_on_demand');
  assert.equal(created.archived, undefined);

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
  assert.equal(archived.archived, true);
  assert.equal(archived.delivery, 'auto', 'archiving preserves original delivery mode');
  assert.equal(archived.loaded, 'archived');
  assert.equal(archived.content, originalContent, 'archiving does not mutate skill document text');

  // Excluded from both default list() and source:all/active
  const defaultAfter = await catalog.list({});
  assert.ok(!defaultAfter.entries.some(e => e.id === created.id));
  const allAfter = await catalog.list({ source: 'all' });
  assert.ok(!allAfter.entries.some(e => e.id === created.id));
  const activeAfter = await catalog.list({ source: 'active' });
  assert.ok(!activeAfter.entries.some(e => e.id === created.id));
  assert.ok(activeAfter.archivedCount >= 1);
  const archivedAfter = await catalog.list({ source: 'archived' });
  assert.ok(archivedAfter.entries.some(e => e.id === created.id));

  // Double archive rejected
  await assert.rejects(
    catalog.archive({ id: created.id, value: { expectedRevision: archived.revision } }),
    /already archived/i
  );

  const unarchived = await catalog.unarchive({ id: created.id, value: { expectedRevision: archived.revision } });
  assert.equal(unarchived.archived, undefined);
  assert.equal(unarchived.delivery, 'auto', 'unarchiving preserves original delivery mode');
  assert.equal(unarchived.loaded, 'available_on_demand');
  assert.equal(unarchived.content, originalContent);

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
