import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve('.github/scripts/updater-manifest.mjs');
let dir = '';

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-manifest-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** Files of a release as the builds leave them: `sub/name`, each with these contents. */
function assets(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
}
function run(env: Record<string, string> = {}) {
  const output = path.join(dir, 'github-output.txt');
  const r = spawnSync(process.execPath, [SCRIPT, dir, 'v0.9.0', 'owner/repo'], { encoding: 'utf8', env: { ...process.env, REQUIRE_UPDATER: '', GITHUB_OUTPUT: output, ...env } });
  const manifestPath = path.join(dir, 'latest.json');
  return {
    status: r.status, stdout: r.stdout,
    manifest: fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null,
    attach: fs.existsSync(output) ? fs.readFileSync(output, 'utf8').split('\n').filter(l => l && !/^files<<EOF$|^EOF$/.test(l)) : [],
  };
}

const ALL = {
  'windows/PhotoPane_0.9.0_x64-setup.exe': 'exe', 'windows/PhotoPane_0.9.0_x64-setup.exe.sig': 'sig-nsis\n',
  'windows/PhotoPane_0.9.0_x64_en-US.msi': 'msi', 'windows/PhotoPane_0.9.0_x64_en-US.msi.sig': 'sig-msi',
  'windows/PhotoPane_0.9.0_x64_portable.zip': 'zip',
  'macos/PhotoPane_0.9.0_universal.dmg': 'dmg',
  'macos/PhotoPane.app.tar.gz': 'tar', 'macos/PhotoPane.app.tar.gz.sig': 'sig-mac',
  'linux/PhotoPane_0.9.0_amd64.AppImage': 'appimage', 'linux/PhotoPane_0.9.0_amd64.AppImage.sig': 'sig-appimage',
  'linux/PhotoPane_0.9.0_amd64.deb': 'deb', 'linux/PhotoPane_0.9.0_amd64.deb.sig': 'sig-deb',
  'linux/PhotoPane-0.9.0-1.x86_64.rpm': 'rpm', 'linux/PhotoPane-0.9.0-1.x86_64.rpm.sig': 'sig-rpm',
};

describe('the updater manifest of a release (latest.json)', () => {
  it('lists every signed bundle under the keys the updater asks for', () => {
    assets(ALL);
    const r = run({ REQUIRE_UPDATER: '1' });
    expect(r.status).toBe(0);
    const m = r.manifest;
    expect(m.version).toBe('0.9.0');
    expect(m.notes).toBe('https://github.com/owner/repo/releases/tag/v0.9.0');
    expect(Number.isNaN(Date.parse(m.pub_date))).toBe(false);
    expect(Object.keys(m.platforms).sort()).toEqual([
      'darwin-aarch64', 'darwin-aarch64-app', 'darwin-x86_64', 'darwin-x86_64-app',
      'linux-x86_64', 'linux-x86_64-appimage', 'linux-x86_64-deb', 'linux-x86_64-rpm',
      'windows-x86_64', 'windows-x86_64-msi', 'windows-x86_64-nsis',
    ]);
    const base = 'https://github.com/owner/repo/releases/download/v0.9.0/';
    // the signature is the .sig file's text, trimmed; the address is the bundle's, not the .sig's
    expect(m.platforms['windows-x86_64']).toEqual({ signature: 'sig-nsis', url: base + 'PhotoPane_0.9.0_x64-setup.exe' });
    expect(m.platforms['windows-x86_64-nsis']).toEqual(m.platforms['windows-x86_64']);
    expect(m.platforms['windows-x86_64-msi']).toEqual({ signature: 'sig-msi', url: base + 'PhotoPane_0.9.0_x64_en-US.msi' });
    expect(m.platforms['darwin-aarch64']).toEqual({ signature: 'sig-mac', url: base + 'PhotoPane.app.tar.gz' });
    expect(m.platforms['darwin-x86_64']).toEqual(m.platforms['darwin-aarch64']);
    expect(m.platforms['linux-x86_64']).toEqual({ signature: 'sig-appimage', url: base + 'PhotoPane_0.9.0_amd64.AppImage' });
    expect(m.platforms['linux-x86_64-deb'].url).toBe(base + 'PhotoPane_0.9.0_amd64.deb');
    expect(m.platforms['linux-x86_64-rpm'].url).toBe(base + 'PhotoPane-0.9.0-1.x86_64.rpm');
  });

  it('attaches the installers, the macOS update bundle and latest.json, never the .sig files', () => {
    assets(ALL);
    const { attach } = run();
    const ends = (s: string) => attach.some(a => a.endsWith(s));
    for (const e of ['*.exe', '*.msi', '*.zip', '*.dmg', '*.deb', '*.rpm', '*.AppImage', '*.app.tar.gz', '/latest.json']) expect(ends(e), e).toBe(true);
    expect(attach.some(a => a.includes('.sig'))).toBe(false);
  });

  it('escapes a file name with spaces in its address', () => {
    assets({ 'w/Photo Pane-setup.exe': 'exe', 'w/Photo Pane-setup.exe.sig': 's' });
    expect(run().manifest.platforms['windows-x86_64'].url).toMatch(/\/Photo%20Pane-setup\.exe$/);
  });

  it('writes no manifest for a build without signatures, and attaches only the installers', () => {
    assets({ 'windows/PhotoPane_0.9.0_x64-setup.exe': 'exe', 'macos/PhotoPane.app.tar.gz': 'tar' });
    const r = run();
    expect(r.status).toBe(0);
    expect(r.manifest).toBeNull();
    expect(r.attach.some(a => a.endsWith('latest.json') || a.endsWith('*.app.tar.gz'))).toBe(false);
    expect(r.attach.some(a => a.endsWith('*.exe'))).toBe(true);
  });

  it('ignores signatures of files the updater does not install', () => {
    assets({ 'w/PhotoPane_portable.zip': 'zip', 'w/PhotoPane_portable.zip.sig': 's' });
    expect(run().manifest).toBeNull();
  });

  it('fails a release that leaves a platform without its update', () => {
    const { ['macos/PhotoPane.app.tar.gz.sig']: _mac, ...rest } = ALL;
    assets(rest);
    const strict = run({ REQUIRE_UPDATER: '1' });
    expect(strict.status).toBe(1);
    expect(strict.stdout).toContain('darwin-aarch64');
    expect(strict.stdout).toContain('darwin-x86_64');
    expect(strict.stdout).not.toContain('windows-x86_64');
    // (a test build, without the requirement, still gets the manifest of what was signed)
    const loose = run();
    expect(loose.status).toBe(0);
    expect(Object.keys(loose.manifest.platforms)).not.toContain('darwin-aarch64');
  });
});
