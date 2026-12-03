// The desktop app's updater manifest (latest.json) for a release: every signed bundle (a .sig file next to it) under
// the platform keys Tauri's updater looks for; the signatures are copied into it from the .sig files, which are not
// attached to the release themselves. Writes <dir>/latest.json and, for the release step, the list of files to attach:
// the installers, plus (only when there are signed bundles: a build without the signing key has none) the macOS
// .app.tar.gz the updater downloads and latest.json.
//   node updater-manifest.mjs <assets dir> <tag> <owner/repo>
import fs from 'node:fs';
import path from 'node:path';

const [dir, tag, repo] = process.argv.slice(2);
const files = [];
const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
walk(dir);

// Windows: the NSIS installer is the default; an app installed from the MSI asks for its own key
const KEYS = [
  [/-setup\.exe\.sig$/, ['windows-x86_64', 'windows-x86_64-nsis']],
  [/\.msi\.sig$/, ['windows-x86_64-msi']],
  [/\.app\.tar\.gz\.sig$/, ['darwin-aarch64', 'darwin-x86_64', 'darwin-aarch64-app', 'darwin-x86_64-app']],
  [/\.AppImage\.sig$/, ['linux-x86_64', 'linux-x86_64-appimage']],
  [/\.deb\.sig$/, ['linux-x86_64-deb']],
  [/\.rpm\.sig$/, ['linux-x86_64-rpm']],
];
const platforms = {};
for (const sig of files.filter(f => f.endsWith('.sig'))) {
  const keys = KEYS.find(([re]) => re.test(path.basename(sig)))?.[1];
  if (!keys) continue;
  const name = path.basename(sig, '.sig');
  const entry = { signature: fs.readFileSync(sig, 'utf8').trim(), url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}` };
  for (const k of keys) platforms[k] = entry;
}

// a release must reach every desktop app: one platform left unsigned (its build failed to sign) is an error
const missing = ['windows-x86_64', 'darwin-aarch64', 'darwin-x86_64', 'linux-x86_64'].filter(k => !platforms[k]);
if (process.env.REQUIRE_UPDATER && missing.length) {
  console.log(`::error::A release needs the updater files of every platform; not signed: ${missing.join(', ')} (is TAURI_SIGNING_PRIVATE_KEY in the secrets?)`);
  process.exit(1);
}

// (zip: the portable version for Windows)
const attach = ['exe', 'msi', 'zip', 'dmg', 'deb', 'rpm', 'AppImage'].map(e => `${dir}/**/*.${e}`);
if (Object.keys(platforms).length) {
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({
    version: tag.replace(/^v/, ''),
    notes: `https://github.com/${repo}/releases/tag/${tag}`,
    pub_date: new Date().toISOString(),
    platforms,
  }, null, 2));
  attach.push(`${dir}/**/*.app.tar.gz`, `${dir}/latest.json`);
  console.log(`latest.json: ${Object.keys(platforms).join(', ')}`);
} else {
  console.log('no signed bundles: no latest.json (TAURI_SIGNING_PRIVATE_KEY not set?)');
}

if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `files<<EOF\n${attach.join('\n')}\nEOF\n`);
