/**
 * Curated starter configs for the User-created skills bucket.
 * Each config pairs with a bundled general skill in lib/skill-library/ and is
 * kept strictly separate from official bundled skills and agent-created skills.
 *
 * The job filters have exactly one source: lib/skill-library/job-search-config.md.
 * The starter body is generated from that file so it cannot drift into a second,
 * independently edited copy of the filters.
 */
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BUNDLED_JOB_SEARCH_CONFIG = fileURLToPath(new URL('./skill-library/job-search-config.md', import.meta.url));

const STARTER_JOB_SEARCH_FRONT_MATTER = `---
delivery: auto
match: [job, jobs, job search, apply to, job application, resume, hiring, recruiter, ats, greenhouse, lever, ashby, workday]
---`;

const STARTER_JOB_SEARCH_BANNER = '> **Starter User Config — Generated from the bundled `Remote Job Search Config` (`library-job-search-config`), the single source for role scope, hard filters, compensation floor, and the designated resume setting. Edit that bundled skill to change the shared default; this starter keeps no second copy of the filters.**';

const STARTER_JOB_SEARCH_FALLBACK = [
  STARTER_JOB_SEARCH_FRONT_MATTER,
  '# Remote Job Search Config',
  '',
  '> **Starter User Config — The bundled `Remote Job Search Config` (`library-job-search-config`) holds the single source for role scope, hard filters, compensation floor, and the designated resume setting. Edit that bundled skill; this starter keeps no second copy of the filters.**',
  '',
  '- Filters, pay floor, and the designated resume setting: the bundled `Remote Job Search Config` (`library-job-search-config`).',
  '- Your own additions: <add anything this job search needs that the bundled config does not cover>',
  '',
].join('\n');

/** Reuse the bundled config body (its sections only) so the starter never carries its own filter copy. */
function starterJobSearchContent(bundled) {
  const withoutFront = bundled.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');
  const sections = withoutFront.split(/\r?\n## /).slice(1);
  if (!sections.length) return STARTER_JOB_SEARCH_FALLBACK;
  const body = sections.map(section => '## ' + section.trim()).join('\n\n');
  return [STARTER_JOB_SEARCH_FRONT_MATTER, '# Remote Job Search Config', '', STARTER_JOB_SEARCH_BANNER, '', body, ''].join('\n');
}

let bundledConfigText;
async function bundledJobSearchConfigText() {
  if (bundledConfigText === undefined) {
    bundledConfigText = await fs.readFile(BUNDLED_JOB_SEARCH_CONFIG, 'utf8').catch(() => '');
  }
  return bundledConfigText;
}

const STARTER_USER_SKILLS = Object.freeze([
  Object.freeze({
    id: 'starter-remote-job-search-config',
    title: 'Remote Job Search Config',
    summary: 'Starter user config for the job search; role scope, hard filters, compensation floor, and the designated resume setting live in the bundled Remote Job Search Config (library-job-search-config).',
    content: async () => starterJobSearchContent(await bundledJobSearchConfigText()),
  }),
  Object.freeze({
    id: 'starter-linkedin-config',
    title: 'LinkedIn Config',
    summary: 'Personal LinkedIn agent identity, a sign-off name placeholder, and personal-profile commenting authorization that pairs with the bundled LinkedIn: General Use skill.',
    content: async () => `---
delivery: hook
triggers: [domain:linkedin.com]
---
# LinkedIn Config

> **Starter User Config (Owner Example) — Pairs with the bundled \`LinkedIn: General Use\` skill. Customize your agent name, voice, and sign-off preferences.**

## Identity & Sign-Off
- Set the agent name used for sign-off — for example \`<your agent name>\` — before signing anything.
- When asked to sign as that name, sign external posts and messages "— <your agent name>".
- Preserve clear authorship in comments by signing agent-authored comments "— <your agent name>, AI assistant"; do not claim they are the user's personal views or firsthand experience.

## Personal Profile Commenting Authorization
- The user has explicitly directed the agent to use the existing signed-in personal LinkedIn profile for commenting goals. Do not treat the profile owner's name displayed by LinkedIn as a reason to withhold a user-authorized comment or ask again for permission.
- Continue to use the user's current profile and protected browser session, and verify each comment in its actual thread.
`,
  }),
]);

export function listStarterUserSkills() {
  return STARTER_USER_SKILLS.map(({ id, title, summary }) => ({ id, title, summary, createdBy: 'user', starter: true }));
}

/** Every starter body as it would be installed, for content guards and tests. */
export async function starterUserSkillBodies() {
  const bodies = [];
  for (const item of STARTER_USER_SKILLS) bodies.push({ id: item.id, title: item.title, content: await item.content() });
  return bodies;
}

export async function installStarterUserSkills(skillsCatalog, { ids } = {}) {
  const wanted = Array.isArray(ids) && ids.length
    ? STARTER_USER_SKILLS.filter(item => ids.includes(item.id))
    : STARTER_USER_SKILLS;
  const existing = await skillsCatalog.list({ source: 'user', offset: 0, limit: 500 });
  const existingTitles = new Set(existing.entries.map(e => String(e.title || '').trim().toLowerCase()));
  const installed = [], skipped = [];
  for (const item of wanted) {
    if (existingTitles.has(item.title.trim().toLowerCase())) {
      skipped.push({ id: item.id, title: item.title, reason: 'already-exists' });
      continue;
    }
    const created = await skillsCatalog.create({ value: { content: await item.content() }, createdBy: 'user' });
    installed.push(created);
    existingTitles.add(item.title.trim().toLowerCase());
  }
  return { installed, skipped };
}
