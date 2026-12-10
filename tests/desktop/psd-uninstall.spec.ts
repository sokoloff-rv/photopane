import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Output of a Windows PowerShell script (its lines joined: one command line). */
async function powershell(lines: string[]) {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lines.join('; ')], { timeout: 30_000 });
  return stdout.trim();
}
const quoted = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** PhotoPane's PSD registration as associate_psd (main.rs) writes it, under a key of file classes in HKCU. */
async function register(classes: string, command: string, extDefault: string) {
  await powershell([
    '$r = [Microsoft.Win32.Registry]::CurrentUser',
    `$k = $r.CreateSubKey(${quoted(`${classes}\\PhotoPane.psd`)}); $k.SetValue('', 'PSD Document'); $k.Close()`,
    `$k = $r.CreateSubKey(${quoted(`${classes}\\PhotoPane.psd\\shell\\open\\command`)}); $k.SetValue('', ${quoted(command)}); $k.Close()`,
    `$k = $r.CreateSubKey(${quoted(`${classes}\\.psd`)}); $k.SetValue('', ${quoted(extDefault)}); $k.Close()`,
    // (another program's entry in "Open with" too)
    `$k = $r.CreateSubKey(${quoted(`${classes}\\.psd\\OpenWithProgids`)}); $k.SetValue('PhotoPane.psd', ''); $k.SetValue('Other.psd', ''); $k.Close()`,
  ]);
}

/** What there is of it: the class, .psd's default (null: none), the "Open with" entries. */
async function registration(classes: string): Promise<{ class: boolean; extDefault: string | null; openWith: string[] }> {
  return JSON.parse(await powershell([
    '$r = [Microsoft.Win32.Registry]::CurrentUser',
    `$class = $r.OpenSubKey(${quoted(`${classes}\\PhotoPane.psd`)})`,
    `$ext = $r.OpenSubKey(${quoted(`${classes}\\.psd`)})`,
    `$with = $r.OpenSubKey(${quoted(`${classes}\\.psd\\OpenWithProgids`)})`,
    '$names = @(if ($with) { $with.GetValueNames() | Sort-Object })',
    '$default = if ($ext) { $ext.GetValue($null) } else { $null }',
    'ConvertTo-Json -Compress -InputObject @{ class = ($null -ne $class); extDefault = $default; openWith = $names }',
  ]));
}

test('Windows desktop: uninstalling with the MSI removes PhotoPane\'s own PSD registration where it opens this PhotoPane', async () => {
  test.skip(process.platform !== 'win32', 'Requires the Windows PhotoPane executable.');
  const executable = resolve(process.env.PP_DESKTOP_EXE || 'src-tauri/target/release/photopane.exe');
  const buildHint = `Cannot use the Windows executable at "${executable}". Build PhotoPane or set PP_DESKTOP_EXE.`;
  const binary = await stat(executable).catch(err => { throw new Error(buildHint, { cause: err }); });
  if (!binary.isFile()) throw new Error(buildHint);

  // The registrations go under a key of the test's own, not the user's file classes (the flag's second argument).
  const root = `Software\\PhotoPaneDesktopTest-${process.pid}-${Date.now()}`;
  const work = await mkdtemp(join(tmpdir(), 'photopane-desktop-'));
  const appPath = join(work, 'photopane.exe');
  // The MSI's uninstaller starts PhotoPane.exe with the flag (psd-icon.wxs): PhotoPane does that and quits by itself,
  // without a window and without asking a PhotoPane that runs.
  const forget = (classes: string) => run(appPath, ['--forget-psd', classes], { cwd: work, timeout: 15_000 });
  try {
    await copyFile(executable, appPath);
    const ours = `"${appPath}" "%1"`;

    // this PhotoPane's: the class and its "Open with" entry go, .psd's default too while it names the class
    const named = `${root}\\named\\Classes`;
    await register(named, ours, 'PhotoPane.psd');
    await forget(named);
    expect(await registration(named)).toEqual({ class: false, extDefault: null, openWith: ['Other.psd'] });

    // .psd's default names another program's class: it stays
    const other = `${root}\\other-default\\Classes`;
    await register(other, ours, 'Other.psd');
    await forget(other);
    expect(await registration(other)).toEqual({ class: false, extDefault: 'Other.psd', openWith: ['Other.psd'] });

    // another PhotoPane's (the other installer's, another copy): all of it stays
    const another = `${root}\\another\\Classes`;
    await register(another, '"C:\\Program Files\\PhotoPane\\PhotoPane.exe" "%1"', 'PhotoPane.psd');
    await forget(another);
    expect(await registration(another)).toEqual({ class: true, extDefault: 'PhotoPane.psd', openWith: ['Other.psd', 'PhotoPane.psd'] });
  } finally {
    await powershell([`[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree(${quoted(root)}, $false)`]).catch(() => {});
    await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
