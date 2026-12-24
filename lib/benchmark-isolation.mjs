import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Creates a disposable benchmark profile with an isolated data directory,
 * fixed working folder, memory disabled, and an explicit recorded skill set
 * (excluding ambient user skills unless explicitly requested).
 */
export async function createIsolatedBenchmarkEnvironment({
  baseDir = os.tmpdir(),
  prefix = 'blackice-benchmark-',
  recordedSkillIds = [],
  memorySnapshotVersion = null,
} = {}) {
  if (!Array.isArray(recordedSkillIds) || recordedSkillIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw Object.assign(new Error('recordedSkillIds must be an array of nonempty skill IDs.'), { code: 'BENCHMARK_ISOLATION_INVALID' });
  }
  const profileDir = await fs.mkdtemp(path.join(path.resolve(baseDir), prefix));
  const dataDir = path.join(profileDir, 'data');
  const workspaceDir = path.join(profileDir, 'workspace');
  const identityDir = path.join(dataDir, 'identity');
  await fs.mkdir(identityDir, { recursive: true });
  await fs.mkdir(workspaceDir, { recursive: true });

  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    profileDir,
    dataDir,
    workspaceDir,
    memoryMode: memorySnapshotVersion ? 'versioned-snapshot' : 'off',
    memorySnapshotVersion,
    excludeAmbientUserSkills: true,
    recordedSkillIds: [...new Set(recordedSkillIds)].sort(),
  };
  const manifestPath = path.join(profileDir, 'benchmark-isolation.json');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });

  return {
    profileDir,
    dataDir,
    workspaceDir,
    manifestPath,
    manifest,
    args: [`--profile-dir=${profileDir}`],
    async cleanup() {
      await fs.rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

/**
 * Verifies that none of the supplied canary markers from personal memory files
 * leaked into a benchmark transcript or output payload.
 */
export function assertNoMarkerLeak(transcriptText, markers) {
  const haystack = typeof transcriptText === 'string' ? transcriptText : JSON.stringify(transcriptText ?? '');
  const list = Array.isArray(markers) ? markers : [markers];
  for (const marker of list) {
    if (typeof marker !== 'string' || !marker) continue;
    if (haystack.includes(marker)) {
      throw Object.assign(
        new Error(`Benchmark transcript leaked personal-memory marker: ${marker}`),
        { code: 'BENCHMARK_MARKER_LEAK', marker },
      );
    }
  }
  return { clean: true, checkedMarkers: list.filter(Boolean).length };
}
