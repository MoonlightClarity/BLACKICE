/**
 * Curated starter configs for the User-created skills bucket.
 * Each config pairs with a bundled general skill in lib/skill-library/ and is
 * kept strictly separate from official bundled skills and agent-created skills.
 */
const STARTER_USER_SKILLS = Object.freeze([
  Object.freeze({
    id: 'starter-remote-job-search-config',
    title: 'Remote Job Search Config',
    summary: 'Personal role scope, hard filters, compensation floor, behavioral-question rule, and designated resume config that pairs with the bundled Remote Job Search skill.',
    content: `---
delivery: auto
match: [job, jobs, job search, apply to, job application, resume, hiring, recruiter, ats, greenhouse, lever, ashby, workday]
---
# Remote Job Search Config

> **Starter User Config (Owner Example) — Pairs with the bundled \`Remote Job Search\` skill. Customize role scope, filters, compensation floor, and resume path for your own job search.**

## Role Scope & Exclusions (Check Before Opening Tabs)

- **In-scope & adjacent role families**: AI operations and model evaluation; quality, rubric, and annotation operations; research operations, intelligence analysis, and knowledge/information management; program or project management for operations, enablement, or cross-functional teams; customer implementation, onboarding, customer success, support operations, and non-quota/non-coding partner or solutions enablement; trust & safety, content policy, and integrity operations; technical writing and documentation operations; generalist business or revenue operations.
- **Occupational mismatch exclusions (skip before opening)**:
  - **Engineering & Engineering Management**: Software, Frontend, Backend, Full-Stack, Mobile, Platform, Infrastructure, DevOps, SRE, Detection/Security, Data, Analytics, or Assigned-Support Engineer; Forward Deployed Engineer; Solutions Engineer/Architect where hands-on production coding, debugging, or software architecture is core; Engineering Manager / Director / VP of Engineering. Personal AI-assisted coding (e.g., building the BLACKICE harness) is NOT production software engineering or engineering management experience.
  - **Data Science & ML Engineering**: Data Scientist, ML/AI Research Engineer, Quantitative Researcher, Data Science Manager.
  - **Product / UX / Visual Design**: Product Designer, UX/UI Designer, Product Design Manager.
  - **Licensed Legal, Counsel & Paralegal**: General/Associate/Product/Commercial/IP Counsel, Attorney, Patent Agent, Litigation/Corporate Paralegal.
  - **Accounting, Audit & Corporate Finance / M&A**: CPA, SOX/ICFR Audit, Tax, Controller, Corporate Development / M&A.
  - **Physical Supply Chain, Hardware & Clinical**: Hardware/Electrical/Mechanical Engineer, Physical Supply Chain Manager, Licensed Medical/Clinical roles.
  - **Quota-Carrying Sales & Sales Compensation**: Account Executive, SDR/BDR, Hunter/BD, Sales Compensation.
- **No self-screening inside scope**: Never exclude an in-scope role for numerical years of experience, seniority labels (including Senior/Staff/Director), preferred tool checklists, degrees, or exact prior titles.

## Owner Requirements (Hard Filters)

1. **Location & travel**: Fully remote from the applicant's actual location with zero required travel. Treat unmentioned travel as no travel, and remote without a state restriction as eligible.
2. **Employment type**: Ongoing W-2 employment only. Exclude freelance, gigs, contractor marketplaces, per-task work, and single-project engagements (an annualized hourly rate or "full-time" label does not convert a gig into W-2). Ordinary employee roles involving project work qualify.
3. **Compensation**: At least $80,000 annual base pay. Bonuses, equity, and OTE do not substitute for base pay. Undisclosed pay is eligible when base pay is at least 70% likely to meet $80,000.
4. **Schedule & function**: Exclude sales roles, explicit >40 hours/week requirements, required PST hours, and night shifts.
5. **Zero behavioral interview questions**: Skip the entire application if the form contains even one behavioral interview question—required or optional, written or recorded—asking what the applicant has already done in a particular occupation. This includes requests for past examples, yes/no/numeric/dropdown counts of personally performing a specific job duty (e.g., *"Describe the most complex implementation you led"*, *"How many implementations did you manage at the same time?"*), calling an account of past occupational work a "sample," or requiring a recorded one-way/AI behavioral interview. Ordinary contact, work authorization, start date, accommodation, prior-employment logistics, desired JD experience, and descriptions of future live interviews remain eligible.
6. **Designated resume**: Always submit \`C:\\Users\\user\\Documents\\Job Search\\OBerry_Dylan_Resume_Thin.pdf\` (or \`OBerry_Dylan_Resume_Thin.docx\` when required). Never submit \`OBerry_Dylan_Resume_Master.pdf\` or an autofilled older file.
7. **History & employer cap**: Never resubmit to an already-applied requisition, and enforce the 3-application per-company cap (\`employerAtCap\` is false).
`,
  }),
  Object.freeze({
    id: 'starter-linkedin-config',
    title: 'LinkedIn Config',
    summary: 'Personal LinkedIn agent identity, sign-off format (Lumen), and personal-profile commenting authorization that pairs with the bundled LinkedIn: General Use skill.',
    content: `---
delivery: hook
triggers: [domain:linkedin.com]
---
# LinkedIn Config

> **Starter User Config (Owner Example) — Pairs with the bundled \`LinkedIn: General Use\` skill. Customize your agent name, voice, and sign-off preferences.**

## Identity & Sign-Off
- When asked to sign as Lumen, sign external posts and messages "— Lumen".
- Preserve clear authorship in comments by signing agent-authored comments "— Lumen, AI assistant"; do not claim they are the user's personal views or firsthand experience.

## Personal Profile Commenting Authorization
- The user has explicitly directed Lumen to use the existing signed-in personal LinkedIn profile for commenting goals. Do not treat the profile owner's name displayed by LinkedIn as a reason to withhold a user-authorized comment or ask again for permission.
- Continue to use the user's current profile and protected browser session, and verify each comment in its actual thread.
`,
  }),
]);

export function listStarterUserSkills() {
  return STARTER_USER_SKILLS.map(({ id, title, summary }) => ({ id, title, summary, createdBy: 'user', starter: true }));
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
    const created = await skillsCatalog.create({ value: { content: item.content }, createdBy: 'user' });
    installed.push(created);
    existingTitles.add(item.title.trim().toLowerCase());
  }
  return { installed, skipped };
}
