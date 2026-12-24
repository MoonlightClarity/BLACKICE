import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createIsolatedBenchmarkEnvironment, assertNoMarkerLeak } from '../lib/benchmark-isolation.mjs';
import { createSkillsCatalog } from '../lib/skills-catalog.mjs';

test('isolated benchmark profile excludes personal memory files and user skills pointing to durable stores', async t => {
  const canary = 'CANARY_PERSONAL_MEMORY_9F3A7C';
  const personalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-personal-'));
  t.after(() => fs.rm(personalRoot, { recursive: true, force: true }));

  const personalData = path.join(personalRoot, 'data');
  await fs.mkdir(path.join(personalData, 'identity'), { recursive: true });
  await fs.writeFile(path.join(personalData, 'knowledge.json'), JSON.stringify({ notes: [canary] }));
  await fs.writeFile(path.join(personalData, 'learning.json'), JSON.stringify({ lessons: [canary] }));
  await fs.writeFile(path.join(personalData, 'identity', 'USER.md'), `# User\n${canary}\n`);

  const personalCatalog = createSkillsCatalog({ dataDir: personalData });
  await personalCatalog.create({
    value: {
      content: `# Personal Ergonomics\n\n## Durable stores worth reading directly\n- ${personalData}\\knowledge.json (${canary})\n`,
    },
  });

  const env = await createIsolatedBenchmarkEnvironment({
    recordedSkillIds: ['library-first-principles-diagnosis'],
  });
  t.after(() => env.cleanup());

  assert.deepEqual(env.args, [`--profile-dir=${env.profileDir}`]);
  assert.equal(env.manifest.memoryMode, 'off');
  assert.equal(env.manifest.excludeAmbientUserSkills, true);
  assert.deepEqual(env.manifest.recordedSkillIds, ['library-first-principles-diagnosis']);

  // Isolated catalog has no user-created skills and no canary marker
  const benchCatalog = createSkillsCatalog({ dataDir: env.dataDir });
  const listed = await benchCatalog.list({ limit: 100 });
  assert.equal(listed.entries.some(row => row.source === 'user'), false);
  assert.equal(listed.entries.some(row => row.title === 'Personal Ergonomics'), false);

  const serializedTranscript = JSON.stringify({ manifest: env.manifest, skills: listed.entries });
  assert.deepEqual(assertNoMarkerLeak(serializedTranscript, [canary]), { clean: true, checkedMarkers: 1 });

  // Marker leak detector catches leaked personal notes
  assert.throws(
    () => assertNoMarkerLeak(`Response accidentally quoted ${canary}`, [canary]),
    err => err.code === 'BENCHMARK_MARKER_LEAK',
  );
});
