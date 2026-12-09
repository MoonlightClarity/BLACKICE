import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = new URL('../desktop/upgrade-preflight.ps1', import.meta.url);
const windowsOnly = process.platform === 'win32';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('NSIS upgrade hook handles existing installs but does not change ordinary desktop shutdown', async () => {
  const [nsh, powershell, builder, signing] = await Promise.all([
    fs.readFile(new URL('../desktop/installer.nsh', import.meta.url), 'utf8'),
    fs.readFile(helper, 'utf8'),
    fs.readFile(new URL('../desktop/electron-builder.yml', import.meta.url), 'utf8'),
    fs.readFile(new URL('../scripts/release-signing.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(nsh, /!macro customInit/);
  assert.match(nsh, /!macro customCheckAppRunning/);
  assert.match(nsh, /!macro customUnInit/);
  assert.match(nsh, /!macro customInstall/);
  assert.match(nsh, /-VerifyVersion/);
  assert.match(nsh, /nsExec::ExecToStack/);
  assert.match(nsh, /SetErrorLevel 1/);
  assert.match(nsh, /Quit/);
  assert.match(powershell, /--quit/);
  assert.match(powershell, /remote-availability-worker/);
  assert.match(powershell, /!\(Is-BlackiceExitObserver \$p\)/);
  assert.match(powershell, /crashpad-handler/);
  assert.match(powershell, /Get-CimInstance Win32_Process/);
  assert.match(builder, /include: desktop\/installer\.nsh/);
  assert.match(builder, /runAfterFinish: true/);
  assert.match(signing, /runAfterFinish:true/);
  assert.match(builder, /!desktop\/upgrade-preflight\.ps1/);
  assert.match(signing, /nsis:\{include:'desktop\/installer\.nsh'/);
});

test('native in-place upgrade releases abandoned helper processes, without stopping another installation',
  { skip: !windowsOnly, timeout: 30000 }, async t => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-upgrade-process-'));
    const installRoot = path.join(home, 'custom install', 'BLACKICE');
    await fs.mkdir(installRoot, { recursive: true });
    const exe = path.join(installRoot, 'BLACKICE.exe');
    await fs.copyFile(process.execPath, exe);
    const script = path.join(home, 'remote-availability-worker.mjs');
    await fs.writeFile(script, 'setInterval(() => {}, 1000);\n');
    const children = [];
    t.after(async () => {
      for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await Promise.all(children.map(async child => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        await Promise.race([new Promise(resolve => child.once('exit', resolve)), pause(3000)]);
      }));
      await fs.rm(home, { recursive: true, force: true });
    });
    const start = async (binary, args) => {
      const child = spawn(binary, args, { windowsHide: true, stdio: 'ignore' });
      children.push(child);
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      return child;
    };
    const worker = await start(exe, [script]);
    const crashpad = await start(exe, [script, '--type=crashpad-handler']);
    const observerScript = path.join(installRoot, 'resources', 'app', 'lib', 'desktop-exit-observer.mjs');
    const observerReceipt = path.join(home, 'exit.json');
    await fs.mkdir(path.dirname(observerScript), { recursive: true });
    await fs.writeFile(observerScript, "import fs from 'node:fs'; setTimeout(() => fs.writeFileSync(process.argv[3], 'observed'), 4000);");
    const observer = await start(exe, [observerScript, '--watch-primary', observerReceipt]);
    const otherDir = path.join(home, 'other');
    await fs.mkdir(otherDir);
    const otherExe = path.join(otherDir, 'BLACKICE.exe');
    await fs.copyFile(process.execPath, otherExe);
    const unrelated = await start(otherExe, [script]);
    const inspect = () => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'BLACKICE.exe' } | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress"
    ], { encoding: 'utf8', windowsHide: true, timeout: 12000 });
    const before = inspect();
    assert.equal(before.status, 0, 'Process inventory unavailable: '+before.stderr);
    assert.ok(before.stdout.toLowerCase().includes('blackice.exe'),
      'The native fixture was not visible to Win32_Process: '+before.stdout);
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', fileURLToPath(helper), '-InstallRoot', installRoot,
    ], { env: { ...process.env, LOCALAPPDATA: home, APPDATA: path.join(home, 'profile') },
      encoding: 'utf8', windowsHide: true, timeout: 20000 });
    assert.equal(result.status, 0, result.stderr + '\nCIM before='+before.stdout + '\nCIM after='+inspect().stdout);
    const hasExited = async child => {
      if (child.exitCode !== null || child.signalCode !== null) return true;
      return Promise.race([new Promise(resolve => child.once('exit', () => resolve(true))), pause(2000).then(() => false)]);
    };
    assert.equal(await hasExited(worker), true, 'orphaned remote helper exited; CIM before='+before.stdout+'; CIM after='+inspect().stdout);
    assert.equal(await hasExited(crashpad), true, 'orphaned crash handler exited');
    assert.equal(await hasExited(observer), true);
    assert.equal(observer.exitCode, 0);
    assert.equal(await fs.readFile(observerReceipt, 'utf8'), 'observed');
    assert.equal(unrelated.exitCode, null, 'different installation was untouched');
    assert.equal(unrelated.signalCode, null, 'different installation was not signaled');
    assert.equal(await fs.readFile(script, 'utf8'), 'setInterval(() => {}, 1000);\n');
  });


test('installer path and success checks reject malformed or incomplete destinations before accepting them',
  { skip: !windowsOnly, timeout: 30000 }, async t => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-install-root-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const root = path.join(home, 'custom install');
    const run = (installRoot, ...args) => spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', fileURLToPath(helper), '-InstallRoot', installRoot, ...args,
    ], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    const stripped = root.replace(/[\\\/]/g, '');
    for (const bad of [stripped, root.replace(/\\/g, '/'), path.parse(root).root]) {
      const result = run(bad, '-ValidateOnly');
      assert.equal(result.status, 1, JSON.stringify({ bad, stderr: result.stderr }));
      assert.match(result.stderr, /BLACKICE_INVALID_INSTALL_ROOT/);
    }
    assert.equal(run(root, '-ValidateOnly').status, 0);
    const missing = run(root, '-VerifyVersion', '2.40.142');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /BLACKICE_INSTALL_INCOMPLETE/);
    await fs.mkdir(path.join(root, 'resources', 'app'), { recursive: true });
    await fs.copyFile(process.execPath, path.join(root, 'BLACKICE.exe'));
    await fs.writeFile(path.join(root, 'Uninstall BLACKICE.exe'), 'fixture');
    await fs.writeFile(path.join(root, 'resources', 'app', 'package.json'),
      JSON.stringify({ version: '0.0.0' }));
    const wrong = run(root, '-VerifyVersion', '2.40.142');
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /BLACKICE_INSTALL_VERSION_MISMATCH/);
  });
