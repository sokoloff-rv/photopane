/**
 * The Windows installers' own parts (src-tauri/windows) and what they share with the desktop app (src-tauri/src/main.rs).
 * They are compiled only by the "Desktop builds" workflow and run only on Windows: these check, from the files, that
 * they say what the app expects (the main.rs side has its own tests there, `cargo test`).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';

const read = (p: string) => fs.readFileSync(p, 'utf8');
const MAIN_RS = read('src-tauri/src/main.rs');
const HOOKS = read('src-tauri/windows/installer-hooks.nsh');
const FRAGMENT = read('src-tauri/windows/psd-icon.wxs');
const TEMPLATE = read('src-tauri/windows/main.wxs');
const WINDOWS_CONF = JSON.parse(read('src-tauri/tauri.windows.conf.json'));

/** An XML element by its Id: its opening tag and what is inside it ('' for one that closes itself). */
function element(xml: string, name: string, id: string) {
  const open = new RegExp(`<${name}\\s+Id="${id}"[^>]*>`).exec(xml);
  if (!open) throw new Error(`no <${name} Id="${id}">`);
  if (open[0].endsWith('/>')) return { open: open[0], body: '' };
  const end = xml.indexOf(`</${name}>`, open.index);
  return { open: open[0], body: xml.slice(open.index + open[0].length, end) };
}

/** An NSIS macro's lines, by its name. */
function macro(nsh: string, name: string) {
  const m = new RegExp(`^!macro ${name}\\n([\\s\\S]*?)^!macroend`, 'm').exec(nsh);
  if (!m) throw new Error(`no macro ${name}`);
  return m[1];
}

/** A registry key as main.rs writes it in Rust ("Software\\Classes\\.psd"), as the installers write it. */
const rustKeys = (rust: string) => [...rust.matchAll(/"(Software\\\\Classes\\\\[^"]+)"/g)].map(m => m[1].replace(/\\\\/g, '\\'));

describe('the desktop app opens web pages', () => {
  it('with the system\'s handler for web addresses (ShellExecute), not explorer.exe, which drops the query', () => {
    // (the report form came without the language, the version and the system: explorer.exe opened the address
    // without what follows the "?")
    expect(MAIN_RS).not.toMatch(/Command::new\("explorer(\.exe)?"\)/);
    const opener = /fn open_in_browser\([\s\S]*?\n}\n/.exec(MAIN_RS)?.[0] ?? '';
    expect(opener).toMatch(/if !is_web_address\(url\)/);
    expect(opener).toMatch(/#\[cfg\(windows\)\]\s+let r = shell_open\(url\);/);
    expect(MAIN_RS).toMatch(/ShellExecuteW\(/);
  });
});

describe('the MSI installer (Windows Installer)', () => {
  it('is built from PhotoPane\'s template, made from the one of the Tauri CLI in use', () => {
    expect(WINDOWS_CONF.bundle.windows.wix.template).toBe('windows/main.wxs');
    const lock = JSON.parse(read('package-lock.json'));
    const cli = lock.packages['node_modules/@tauri-apps/cli'].version;
    // (a newer CLI has its own template: PhotoPane's changes are to be made in it again, then this version updated)
    expect(/the one of\s+Tauri CLI (\d+\.\d+\.\d+)/.exec(TEMPLATE)?.[1]).toBe(cli);
  });

  it('gives the Start menu\'s shortcut the icon of PhotoPane.exe, not one kept under the version\'s product code', () => {
    // (a pin made from it kept the path of that icon, which the next update removed: the pin showed a blank page)
    const start = element(TEMPLATE, 'Shortcut', 'ApplicationStartMenuShortcut');
    expect(start.open).toContain('Target="[!Path]"');
    expect(start.open).not.toMatch(/\bIcon=/);
    for (const shortcut of TEMPLATE.match(/<Shortcut\s[^>]*>/g) ?? []) expect(shortcut).not.toMatch(/\bIcon=/);
    // (Programs and Features still shows the product's icon)
    expect(TEMPLATE).toContain('<Property Id="ARPPRODUCTICON" Value="ProductIcon" />');
  });

  it('gives both shortcuts the app\'s AppUserModelID, the one PhotoPane sets for its own windows', () => {
    const id = '<ShortcutProperty Key="System.AppUserModel.ID" Value="{{bundle_id}}"/>';
    expect(element(TEMPLATE, 'Shortcut', 'ApplicationStartMenuShortcut').body).toContain(id);
    const desktop = element(TEMPLATE, 'Shortcut', 'ApplicationDesktopShortcut');
    expect(desktop.open).toContain('Target="[!Path]"');
    expect(desktop.body).toContain(id);
    // (main.rs: the app's identifier, the bundle id of both installers, set before any window opens)
    expect(MAIN_RS).toMatch(/set_taskbar_id\(&context\.config\(\)\.identifier\)/);
    expect(MAIN_RS).toMatch(/SetCurrentProcessExplicitAppUserModelID\(/);
  });

  it('runs PhotoPane.exe to remove its own PSD registration on uninstalling, not on an update', () => {
    const flag = /const FORGET_PSD: &str = "([^"]+)";/.exec(MAIN_RS)?.[1];
    expect(flag).toBe('--forget-psd');
    // (before anything else in main: no window, no other instance asked)
    const start = /fn main\(\) \{([\s\S]*?)let mut context = tauri::generate_context!\(\);/.exec(MAIN_RS)?.[1] ?? '';
    expect(start).toMatch(/if args\.next\(\)\.is_some_and\(\|a\| a\.as_os_str\(\) == std::ffi::OsStr::new\(FORGET_PSD\)\) \{/);
    expect(start).toMatch(/forget_psd\(forget_psd_classes\(classes\.as_deref\(\)\)\);\s+return;/);
    // (the user's file classes; another key only the desktop test's own, which tests/desktop gives)
    const classes = /fn forget_psd_classes\([\s\S]*?\n}\n/.exec(MAIN_RS)?.[0] ?? '';
    expect(classes).toContain('const TEST_KEYS: &str = "Software\\\\PhotoPaneDesktopTest-";');
    expect(classes).toContain('_ => "Software\\\\Classes",');
    expect(read('tests/desktop/psd-uninstall.spec.ts')).toContain('const root = `Software\\\\PhotoPaneDesktopTest-');
    // (Explorer has the change before PhotoPane quits)
    expect(/fn forget_psd\([\s\S]*?\n}\n/.exec(MAIN_RS)?.[0]).toMatch(/associations_changed_before_exit\(\);\n}/);
    expect(MAIN_RS).toMatch(/fn associations_changed_before_exit\(\) \{\s+const SHCNF_FLUSH: u32 = 0x1000;\s+notify_associations\(SHCNF_FLUSH\);/);
    const action = element(FRAGMENT, 'CustomAction', 'PhotoPaneForgetPsd').open;
    // (PhotoPane.exe of the template; as the user, whose registry it is; while the files are still there)
    expect(TEMPLATE).toContain('<File Id="Path" Source="{{main_binary_path}}"');
    expect(action).toContain('FileKey="Path"');
    expect(action).toContain(`ExeCommand="${flag}"`);
    expect(action).toContain('Execute="deferred"');
    expect(action).toContain('Impersonate="yes"');
    expect(action).toContain('Return="ignore"');
    const custom = /<Custom Action="PhotoPaneForgetPsd" Before="RemoveFiles">([^<]*)<\/Custom>/.exec(FRAGMENT);
    // (not when an update removes the old version, nor as LocalSystem: a deployment service's uninstall would start
    // PhotoPane.exe, maybe in a folder its user can write to, with the system's rights)
    expect(custom?.[1]).toBe('REMOVE~="ALL" AND NOT UPGRADINGPRODUCTCODE AND UserSID &lt;&gt; "S-1-5-18"'
      // (and only from Program Files, which only administrators can write to: an uninstall run elevated would start a
      // PhotoPane.exe replaced in a folder its user can write to with an administrator's rights)
      + ' AND ((ProgramFiles64Folder AND INSTALLDIR ~&lt;&lt; ProgramFiles64Folder)'
      + ' OR (ProgramFilesFolder AND INSTALLDIR ~&lt;&lt; ProgramFilesFolder))');
    // (the folder the action's PhotoPane.exe is in: the template's File "Path" is in INSTALLDIR)
    expect(TEMPLATE).toMatch(/<DirectoryRef Id="INSTALLDIR">[\s\S]*?<Component Id="Path"[^>]*>\s*<File Id="Path"/);
    // (it is linked in along with the component the configuration names: they are in one Fragment)
    expect(WINDOWS_CONF.bundle.windows.wix.componentRefs).toContain('PsdFileIcon');
    expect(FRAGMENT.match(/<Fragment>/g)).toHaveLength(1);
  });
});

describe('the NSIS installer (setup.exe)', () => {
  const uninstall = () => macro(HOOKS, 'NSIS_HOOK_POSTUNINSTALL');

  it('removes on uninstalling the PSD registration that associate_psd writes, where it opens this PhotoPane', () => {
    // what associate_psd writes: the class with its open command, .psd's default and its "Open with" entry
    const associate = /fn associate_psd\(\)[\s\S]*?\n}\n/.exec(MAIN_RS)?.[0] ?? '';
    expect(associate).toContain('format!("\\"{}\\" \\"%1\\"", exe)');
    expect(rustKeys(associate)).toEqual(expect.arrayContaining([
      'Software\\Classes\\PhotoPane.psd\\shell\\open\\command',
      'Software\\Classes\\.psd',
      'Software\\Classes\\.psd\\OpenWithProgids',
    ]));
    expect(associate).toContain('ext.set_value("", &"PhotoPane.psd")');
    expect(associate).toContain('with.set_value("PhotoPane.psd", &"")');
    // the uninstaller compares that command with this PhotoPane's (NSIS compares ignoring letter case)
    expect(uninstall()).toContain('ReadRegStr $R0 HKCU "Software\\Classes\\PhotoPane.psd\\shell\\open\\command" ""');
    expect(uninstall()).toContain('${If} $R0 == "$\\"$INSTDIR\\${MAINBINARYNAME}.exe$\\" $\\"%1$\\""');
    expect(uninstall()).toContain('DeleteRegKey HKCU "Software\\Classes\\PhotoPane.psd"');
    expect(uninstall()).toContain('DeleteRegValue HKCU "Software\\Classes\\.psd\\OpenWithProgids" "PhotoPane.psd"');
    // .psd's default only while it names PhotoPane's class
    expect(uninstall()).toMatch(/ReadRegStr \$R0 HKCU "Software\\Classes\\\.psd" ""\s+\$\{If\} \$R0 == "PhotoPane\.psd"\s+DeleteRegValue HKCU "Software\\Classes\\\.psd" ""/);
    // (SHCNE_ASSOCCHANGED, SHCNF_FLUSH: Explorer has it before the uninstaller ends)
    expect(uninstall()).toContain("System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'");
  });

  it('installed into another folder, points that registration at the new PhotoPane.exe when the old one is gone', () => {
    const install = macro(HOOKS, 'NSIS_HOOK_POSTINSTALL');
    const command = 'Software\\Classes\\PhotoPane.psd\\shell\\open\\command';
    const steps = new RegExp([
      `ReadRegStr \\$0 SHELL_CONTEXT "${command.replace(/\\/g, '\\\\')}" ""`,
      '\\$\\{IfNot\\} \\$\\{Errors\\}',
      '[\\s\\S]*?StrCpy \\$1 \\$0 1',
      'StrCpy \\$2 \\$0 "" -(\\d+)',
      'StrLen \\$3 \\$0',
      'IntOp \\$3 \\$3 - (\\d+)',
      '\\$\\{If\\} \\$1 == "\\$\\\\""',
      '\\$\\{AndIf\\} \\$2 == "\\$\\\\" \\$\\\\"%1\\$\\\\""',
      '\\$\\{AndIf\\} \\$3 > 0',
      'StrCpy \\$1 \\$0 \\$3 (\\d+)',
      // never a program that is there: a portable copy's or another installation's
      '\\$\\{IfNot\\} \\$\\{FileExists\\} "\\$1"',
      `WriteRegStr SHELL_CONTEXT "${command.replace(/\\/g, '\\\\')}" "" "\\$\\\\"\\$INSTDIR\\\\\\$\\{MAINBINARYNAME\\}\\.exe\\$\\\\" \\$\\\\"%1\\$\\\\""`,
    ].join('\\s+'));
    const m = steps.exec(install);
    expect(m, 'the steps of NSIS_HOOK_POSTINSTALL').not.toBeNull();
    // the numbers take the program out of the command as associate_psd writes it: "<the program>" "%1"
    const [tail, extra, offset] = [Number(m![1]), Number(m![2]), Number(m![3])];
    const program = 'C:\\Users\\R\\AppData\\Local\\PhotoPane\\photopane.exe', written = `"${program}" "%1"`;
    expect(written.slice(-tail)).toBe('" "%1"');
    expect(written.substr(offset, written.length - extra)).toBe(program);
    // (the registers it uses are given back as they were)
    expect(install.match(/^\s*Push (\$\d)$/gm)?.map(l => l.trim().slice(5))).toEqual(['$0', '$1', '$2', '$3']);
    expect(install.match(/^\s*Pop (\$\d)$/gm)?.map(l => l.trim().slice(4))).toEqual(['$3', '$2', '$1', '$0']);
  });

  it('keeps it when updating: the updater\'s uninstall and the one PhotoPane\'s setup runs before installing', () => {
    expect(uninstall()).toMatch(/ReadEnvStr \$R0 PHOTOPANE_SETUP\s+\$\{If\} \$UpdateMode <> 1\s+\$\{AndIf\} \$R0 != "1"/);
    // (the setup marks its own environment as its window opens, before the page that may run the old uninstaller)
    const init = /^!define MUI_CUSTOMFUNCTION_GUIINIT (\w+)$/m.exec(HOOKS)?.[1];
    expect(init).toBeTruthy();
    expect(HOOKS).toMatch(new RegExp(`^Function ${init}\\n\\s+System::Call 'kernel32::SetEnvironmentVariable\\(t "PHOTOPANE_SETUP", t "1"\\)'\\n^FunctionEnd`, 'm'));
  });
});
