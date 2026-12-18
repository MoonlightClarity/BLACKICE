#!/usr/bin/env node
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

export const TEST_GROUPS = {
  browser: /^browser.*\.test\.mjs$/i,
  firefox: /^firefox.*\.test\.mjs$/i,
  providers: /^(provider|codex|model|llama|claude|minimax).*\.test\.mjs$/i,
  planning: /^(plan|planning|contract|goal|swarm).*\.test\.mjs$/i,
  skills: /^(skill|instruction|soul).*\.test\.mjs$/i,
  direct: /^(direct|mcp|connector|remote).*\.test\.mjs$/i,
};

export function listTestFiles(testsDir) {
  return readdirSync(testsDir)
    .filter(name => name.endsWith('.test.mjs'))
    .sort((a, b) => a.localeCompare(b));
}

export function selectTests(files, { group = null, shard = null } = {}) {
  let selected = [...files];
  if (group) {
    const pattern = TEST_GROUPS[group];
    if (!pattern) {
      throw new Error(`Unknown test group "${group}". Available: ${Object.keys(TEST_GROUPS).join(', ')}`);
    }
    selected = selected.filter(name => pattern.test(name));
  }
  if (shard) {
    const match = /^(\d+)\/(\d+)$/.exec(String(shard).trim());
    if (!match) throw new Error(`Invalid shard "${shard}". Expected "<index>/<total>", e.g. "1/8".`);
    const index = Number(match[1]);
    const total = Number(match[2]);
    if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
      throw new Error(`Invalid shard "${shard}". Index must be between 1 and total.`);
    }
    selected = selected.filter((_, idx) => (idx % total) === (index - 1));
  }
  return selected;
}

export function parseArgs(argv) {
  const options = { group: null, shard: null, concurrency: 4, dryRun: false, listGroups: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--group' && argv[i + 1]) { options.group = argv[++i]; continue; }
    if (arg === '--shard' && argv[i + 1]) { options.shard = argv[++i]; continue; }
    if (arg === '--concurrency' && argv[i + 1]) { options.concurrency = Number(argv[++i]); continue; }
    if (arg === '--dry-run') { options.dryRun = true; continue; }
    if (arg === '--list-groups') { options.listGroups = true; continue; }
    throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 32) {
    throw new Error(`Invalid concurrency "${options.concurrency}". Expected integer 1..32.`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const rootDir = resolve(import.meta.dirname, '..');
  const testsDir = join(rootDir, 'tests');
  const allFiles = listTestFiles(testsDir);

  if (options.listGroups) {
    for (const [name, pattern] of Object.entries(TEST_GROUPS)) {
      const count = allFiles.filter(file => pattern.test(file)).length;
      console.log(`${name}: ${count} files`);
    }
    console.log(`total: ${allFiles.length} files`);
    return;
  }

  const selected = selectTests(allFiles, options);
  if (!selected.length) {
    console.error('No test files matched the requested filters.');
    process.exit(1);
  }

  if (options.dryRun) {
    console.log(JSON.stringify({ total: allFiles.length, selected: selected.length, group: options.group, shard: options.shard, files: selected }, null, 2));
    return;
  }

  const startedAt = Date.now();
  const relPaths = selected.map(name => join('tests', name));
  const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${options.concurrency}`, ...relPaths], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.error(`[run-tests] selected=${selected.length}/${allFiles.length} elapsed=${elapsedSec}s exit=${result.status ?? 1}`);
  process.exit(result.status ?? 1);
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('run-tests.mjs')) {
  main();
}
