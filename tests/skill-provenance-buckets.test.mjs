import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createSkillsCatalog } from '../lib/skills-catalog.mjs';
import { createSkillLibrary } from '../lib/skill-library.mjs';
import { createRetrievalToolHandler } from '../lib/retrieval-tools.mjs';
import { listStarterUserSkills, installStarterUserSkills, starterUserSkillBodies } from '../lib/starter-user-skills.mjs';
import { findUserProfilePath } from '../lib/skill-library.mjs';

test('agent-created skills are tagged createdBy:agent, separated from user-created skills, and require explicit promotion', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-skill-provenance-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const catalog = createSkillsCatalog({ dataDir });
  t.after(() => catalog.close());

  // 1. Agent creates a skill via relay_skills tool -> always tagged createdBy: 'agent'
  const handler = createRetrievalToolHandler({ cwd: process.cwd(), skillsCatalog: catalog });
  const toolResult = await handler({ name: 'relay_skills', arguments: { action: 'create', content: '# Agent Draft Skill\n\nDrafted during a session.' } });
  assert.equal(toolResult.success, true);
  const parsed = JSON.parse(toolResult.contentItems[0].text);
  assert.equal(parsed.entry.createdBy, 'agent');
  assert.equal(parsed.entry.ownerCreated, true);

  // 2. Human creates a skill via catalog.create -> tagged createdBy: 'user'
  const userCreated = await catalog.create({ value: { content: '# User Custom Skill\n\nAuthored by the owner.' }, createdBy: 'user' });
  assert.equal(userCreated.createdBy, 'user');
  assert.equal(userCreated.ownerCreated, true);

  // 3. source='agent' filters strictly to agent-created skills
  const agentList = await catalog.list({ source: 'agent' });
  assert.deepEqual(agentList.entries.map(e => e.id), [parsed.entry.id]);

  // 4. createdBy survives save, archive, unarchive, delete, restore
  const saved = await catalog.save({ id: parsed.entry.id, value: { expectedRevision: parsed.entry.revision, content: '# Agent Draft Skill\n\nUpdated body.' } });
  assert.equal(saved.createdBy, 'agent');
  const archived = await catalog.archive({ id: parsed.entry.id, value: { expectedRevision: saved.revision } });
  assert.equal(archived.createdBy, 'agent');
  assert.equal(archived.archived, true);
  const unarchived = await catalog.unarchive({ id: parsed.entry.id, value: { expectedRevision: archived.revision } });
  assert.equal(unarchived.createdBy, 'agent');
  assert.equal(Boolean(unarchived.archived), false);

  // 5. Explicit owner promotion moves agent-created skill to createdBy: 'user'
  const promoted = await catalog.promote({ id: parsed.entry.id, value: { expectedRevision: unarchived.revision } });
  assert.equal(promoted.createdBy, 'user');
  assert.equal(promoted.ownerCreated, true);
  const afterAgentList = await catalog.list({ source: 'agent' });
  assert.equal(afterAgentList.entries.length, 0);

  // 6. Promoting an already-user skill fails with 409
  await assert.rejects(
    () => catalog.promote({ id: parsed.entry.id, value: { expectedRevision: promoted.revision } }),
    err => err.status === 409,
  );
});

test('packaged skill library rejects entries marked createdBy:agent or userSpecific:true', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-skill-lib-guard-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'sample.md'), '# Sample\n\nBody.\n', 'utf8');
  await fs.writeFile(path.join(root, 'index.json'), JSON.stringify({
    version: 1,
    entries: [{
      id: 'library-sample',
      title: 'Sample',
      description: 'Sample description.',
      tags: ['sample'],
      createdBy: 'agent',
      source: { kind: 'first-party', revision: 'test-1' },
      bodyFile: 'sample.md',
    }],
  }), 'utf8');
  const library = createSkillLibrary({ root });
  await assert.rejects(() => library.list(), /Invalid or duplicate packaged skill library entry/);
});

test('starter user-skill templates install idempotently into User-created skills with createdBy:user', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-starter-skills-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const catalog = createSkillsCatalog({ dataDir });
  t.after(() => catalog.close());

  const starters = listStarterUserSkills();
  assert.ok(starters.length >= 2);
  assert.ok(starters.every(s => s.createdBy === 'user' && s.starter === true));

  const first = await installStarterUserSkills(catalog);
  assert.equal(first.installed.length, starters.length);
  assert.equal(first.skipped.length, 0);
  assert.ok(first.installed.every(s => s.createdBy === 'user' && s.ownerCreated === true));

  // Idempotent second run skips all already-installed starters
  const second = await installStarterUserSkills(catalog);
  assert.equal(second.installed.length, 0);
  assert.equal(second.skipped.length, starters.length);
});

test('starter user configs carry no personal path or identity and derive the job filters from the bundled config',async()=>{
 const bodies=await starterUserSkillBodies();
 assert.ok(bodies.length>=2);
 for(const body of bodies){
  assert.equal(findUserProfilePath(body.content),null,body.id+' must not carry a user-profile path');
  assert.doesNotMatch(body.content,/Lumen|OBerry_Dylan/i,body.id+' must not carry the owner identity');
 }
 const job=bodies.find(body=>body.id==='starter-remote-job-search-config');
 assert.ok(job,'the remote job search starter must exist');
 assert.match(job.content,/Designated resume \(user setting\)/);
 assert.match(job.content,/<your resume path>/);
 const linkedin=bodies.find(body=>body.id==='starter-linkedin-config');
 assert.match(linkedin.content,/<your agent name>/);
 // The filters have one source: the bundled config file, not the starter source.
 const source=await fs.readFile(new URL('../lib/starter-user-skills.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(source,/\$80,000/);
 assert.doesNotMatch(source,/Zero behavioral interview questions/);
 assert.doesNotMatch(source,/Ongoing W-2 employment only/);
 const bundled=await fs.readFile(new URL('../lib/skill-library/job-search-config.md',import.meta.url),'utf8');
 for(const line of bundled.split('\n').filter(line=>/^\d\. /.test(line)))
  assert.ok(job.content.includes(line),'the starter must carry the bundled filter: '+line.slice(0,48));
 assert.doesNotMatch(bundled,/OBerry_Dylan/);
 assert.equal(findUserProfilePath(bundled),null,'the bundled config must not carry a user-profile path');
});
