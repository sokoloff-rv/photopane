// Hide the console window on Windows release builds (not the tests': they print their results).
#![cfg_attr(all(not(debug_assertions), not(test)), windows_subsystem = "windows")]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_window_state::StateFlags;

/// File paths in a command line (a double-clicked .psd, "Open with"), without the program and flags. A relative path
/// (a file named in a terminal: `PhotoPane photo.png`) is made whole in `cwd`, the folder that launch was made in
/// (none known, or empty: left as it is): the page reads the file by its path, copies it (Copy Path) and shows its
/// folder (Show in Explorer) by it, long after, from another folder (a second launch hands its files to the first).
/// A path with `..` in it (`../photo.png`) is given without them (without_steps_up): the page's file access refuses one.
fn files_in(args: impl IntoIterator<Item = String>, cwd: Option<&std::path::Path>) -> Vec<String> {
    let cwd = cwd.filter(|d| !d.as_os_str().is_empty());
    args.into_iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            let path = std::path::Path::new(&a);
            let whole = match cwd {
                Some(dir) if !a.is_empty() && path.is_relative() => dir.join(path),
                _ => path.to_path_buf(),
            };
            if a.is_empty() || !has_steps_up(&whole) {
                return if whole.as_path() == path { a.clone() } else { whole.to_string_lossy().into_owned() };
            }
            without_steps_up(&whole).to_string_lossy().into_owned()
        })
        .collect()
}

/// Whether a path has a `..` in it.
fn has_steps_up(path: &std::path::Path) -> bool {
    path.components().any(|c| c == std::path::Component::ParentDir)
}

/// A whole path with `..` in it, without them: the file's own path as the system finds it where it is there (links
/// followed, as the system reads the `..` after one), else each `..` taking off the folder before it (none above the
/// root). Windows: without the `\\?\` the system's own path comes with (without_verbatim).
fn without_steps_up(path: &std::path::Path) -> std::path::PathBuf {
    match std::fs::canonicalize(path) {
        Ok(found) => without_verbatim(found),
        Err(_) => lexically_without_steps_up(path),
    }
}

/// A path with each `..` taking off the folder before it, `.` dropped; a `..` at the root (or after a drive) is
/// dropped too, and one at the start of a relative path kept.
fn lexically_without_steps_up(path: &std::path::Path) -> std::path::PathBuf {
    use std::path::{Component, PathBuf};
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                let last = out.components().next_back();
                let folder = matches!(last, Some(Component::Normal(_)));
                let root = matches!(last, Some(Component::RootDir | Component::Prefix(_)));
                if folder {
                    out.pop();
                } else if !root {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Windows' own form of a whole path (`\\?\C:\…`, `\\?\UNC\server\share\…`, as canonicalize gives it) as paths
/// are usually written (`C:\…`, `\\server\share\…`): the page shows and copies it. Any other path as it is.
fn without_verbatim(path: std::path::PathBuf) -> std::path::PathBuf {
    let Some(s) = path.to_str() else { return path };
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return std::path::PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        let b = rest.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            return std::path::PathBuf::from(rest);
        }
    }
    path
}

/// The folder PhotoPane was launched in, as it was then (see files_in).
static LAUNCH_DIR: std::sync::OnceLock<Option<std::path::PathBuf>> = std::sync::OnceLock::new();

fn launch_dir() -> Option<&'static std::path::Path> {
    LAUNCH_DIR.get_or_init(|| std::env::current_dir().ok()).as_deref()
}

/// Files the system hands over while PhotoPane runs (a later launch, Windows: three files opened at once start it
/// three times; macOS: Finder opens files in the app, also the one it was started with). An event reaches no one
/// before the page listens, so until it asks (startup_files) they wait here.
#[derive(Default)]
struct OpenedFiles(Mutex<Opened>);

#[derive(Default)]
struct Opened {
    /// the page listens for "open-files": files go to it at once
    ready: bool,
    waiting: Vec<String>,
}

/// Files to open, from the system: to the page, or kept until it asks.
fn open_files<R: tauri::Runtime>(app: &AppHandle<R>, files: Vec<String>) {
    if files.is_empty() {
        return;
    }
    let state = app.state::<OpenedFiles>();
    let mut opened = state.0.lock().unwrap_or_else(PoisonError::into_inner);
    if opened.ready {
        drop(opened);
        let _ = app.emit("open-files", files);
    } else {
        opened.waiting.extend(files);
    }
}

/// The files PhotoPane was started with and those handed over since; the page asks once it listens for more
/// (later ones come as "open-files" events). Each file once: macOS also hands over the one on the command line.
/// A page just loaded has nothing unsaved (one loaded again, after its web view failed, too).
#[tauri::command]
fn startup_files(state: tauri::State<'_, OpenedFiles>) -> Vec<String> {
    UNSAVED.store(false, Ordering::Relaxed);
    let mut opened = state.0.lock().unwrap_or_else(PoisonError::into_inner);
    opened.ready = true;
    let mut files: Vec<String> = Vec::new();
    for f in files_in(std::env::args(), launch_dir()).into_iter().chain(opened.waiting.drain(..)) {
        if !files.contains(&f) {
            files.push(f);
        }
    }
    files
}

/// The portable version's folder (Windows, the zip): "PhotoPane Data" next to PhotoPane.exe. It is there, so the
/// app keeps all it stores in it (see main) and none in the user's profile: the folder can go on a USB stick.
const PORTABLE_DATA: &str = "PhotoPane Data";
static PORTABLE: std::sync::OnceLock<Option<std::path::PathBuf>> = std::sync::OnceLock::new();

fn portable_dir() -> Option<&'static std::path::PathBuf> {
    PORTABLE
        .get_or_init(|| {
            if !cfg!(windows) {
                return None;
            }
            let dir = std::env::current_exe().ok()?.parent()?.join(PORTABLE_DATA);
            dir.is_dir().then_some(dir)
        })
        .as_ref()
}

/// The portable version: the page leaves out what it cannot do there (making PhotoPane the program for .psd files,
/// installing an update itself).
#[tauri::command]
fn is_portable() -> bool {
    portable_dir().is_some()
}

/// The version of the web view PhotoPane runs in. Asked on Linux (cursors.ts): "2.52.6", WebKitGTK's, an older one
/// draws the pointers PhotoPane gives it as pictures blurred on a scaled screen.
#[tauri::command]
fn web_view_version() -> Result<String, String> {
    tauri::webview_version().map_err(|e| e.to_string())
}

/// Windows: PhotoPane as the program for .psd files of this user (Edit → Settings → Open PSD Files in PhotoPane).
/// Not in the portable version: it would leave the system pointing at wherever the stick was.
#[tauri::command]
fn associate_psd() -> Result<(), String> {
    if portable_dir().is_some() {
        return Err("not in the portable version".into());
    }
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let err = |e: std::io::Error| e.to_string();
        let exe = std::env::current_exe().map_err(err)?.to_string_lossy().to_string();
        // the PSD files' own icon; the app's where it is not there (a build run from its folder)
        let icon_value = psd_icon_value().unwrap_or_else(|| format!("\"{}\",0", exe));
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (prog, _) = hkcu.create_subkey("Software\\Classes\\PhotoPane.psd").map_err(err)?;
        prog.set_value("", &"PSD Document").map_err(err)?;
        let (icon, _) = hkcu.create_subkey("Software\\Classes\\PhotoPane.psd\\DefaultIcon").map_err(err)?;
        icon.set_value("", &icon_value).map_err(err)?;
        let (cmd, _) = hkcu.create_subkey("Software\\Classes\\PhotoPane.psd\\shell\\open\\command").map_err(err)?;
        cmd.set_value("", &format!("\"{}\" \"%1\"", exe)).map_err(err)?;
        let (ext, _) = hkcu.create_subkey("Software\\Classes\\.psd").map_err(err)?;
        ext.set_value("", &"PhotoPane.psd").map_err(err)?;
        let (with, _) = hkcu.create_subkey("Software\\Classes\\.psd\\OpenWithProgids").map_err(err)?;
        with.set_value("PhotoPane.psd", &"").map_err(err)?;
        associations_changed();
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("only on Windows".into())
    }
}

/// Windows: the PSD files' own icon, a page with PhotoPane's mark (psd-file.ico, installed next to the app), as a
/// DefaultIcon value (quoted, with its index, as the installers write them); None where it is not there.
#[cfg(windows)]
fn psd_icon_value() -> Option<String> {
    let ico = std::env::current_exe().ok()?.with_file_name("psd-file.ico");
    ico.is_file().then(|| format!("\"{}\",0", ico.display()))
}

/// Windows, at start: PhotoPane's own PSD class (from Settings → Open PSD Files in PhotoPane) shows the PSD files'
/// icon. One registered before there was one names the app's icon, and being the user's, it hides the icon the
/// installer gives the same class (the MSI's "PhotoPane.psd"). Only that key, and only where it is there.
#[cfg(windows)]
fn refresh_psd_icon() {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    const KEY: &str = "Software\\Classes\\PhotoPane.psd\\DefaultIcon";
    let Some(value) = psd_icon_value() else { return };
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(key) = hkcu.open_subkey(KEY) else { return };
    let current: String = key.get_value("").unwrap_or_default();
    if current == value {
        return;
    }
    if let Ok((key, _)) = hkcu.create_subkey(KEY) {
        if key.set_value("", &value).is_ok() {
            associations_changed();
        }
    }
}

/// The flag the MSI's uninstaller starts PhotoPane.exe with (windows/psd-icon.wxs): it removes PhotoPane's own PSD
/// registration (forget_psd) and quits, nothing else starts.
#[cfg(windows)]
const FORGET_PSD: &str = "--forget-psd";

/// Windows, uninstalling PhotoPane: its own PSD registration (Settings → Open PSD Files in PhotoPane, associate_psd)
/// goes with it where it opens this PhotoPane, so double-clicking a PSD file does not start a program that is gone and
/// "Open with" lists no dead entry. The class, its "Open with" entry and .psd's default while it still names the
/// class; another PhotoPane's registration (another copy, the other installer's) and another program's stay. The MSI
/// runs it (FORGET_PSD), not on an upgrade; the NSIS uninstaller does the same itself (installer-hooks.nsh).
/// `classes`: the user's key of file classes (forget_psd_classes).
#[cfg(windows)]
fn forget_psd(classes: &str) {
    use winreg::{enums::{HKEY_CURRENT_USER, KEY_SET_VALUE}, RegKey};
    let Ok(exe) = std::env::current_exe() else { return };
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = |sub: &str| format!("{classes}\\{sub}");
    let read = |sub: &str| -> Option<String> { hkcu.open_subkey(key(sub)).ok()?.get_value("").ok() };
    let cleanup = psd_cleanup(
        read("PhotoPane.psd\\shell\\open\\command").as_deref(),
        read(".psd").as_deref(),
        &exe.to_string_lossy(),
    );
    if !cleanup.class {
        return;
    }
    let _ = hkcu.delete_subkey_all(key("PhotoPane.psd"));
    if let Ok(with) = hkcu.open_subkey_with_flags(key(".psd\\OpenWithProgids"), KEY_SET_VALUE) {
        let _ = with.delete_value("PhotoPane.psd");
    }
    if cleanup.ext_default {
        if let Ok(ext) = hkcu.open_subkey_with_flags(key(".psd"), KEY_SET_VALUE) {
            let _ = ext.delete_value("");
        }
    }
    associations_changed_before_exit();
}

/// The user's key of file classes forget_psd works in: Software\Classes. The Windows desktop test (tests/desktop) gives
/// one of its own after the flag, under Software\PhotoPaneDesktopTest-…; any other is ignored.
#[cfg(any(windows, test))]
fn forget_psd_classes(arg: Option<&str>) -> &str {
    const TEST_KEYS: &str = "Software\\PhotoPaneDesktopTest-";
    match arg {
        Some(key) if key.len() > TEST_KEYS.len() && key.starts_with(TEST_KEYS) => key,
        _ => "Software\\Classes",
    }
}

/// What uninstalling removes of PhotoPane's own PSD registration (forget_psd): the class (with its "Open with" entry)
/// where its open command starts this PhotoPane, .psd's default too while it names the class.
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq)]
struct PsdCleanup {
    class: bool,
    ext_default: bool,
}

/// `command`: the class's open command (`"C:\…\PhotoPane.exe" "%1"`, as associate_psd writes it), `ext_default`:
/// .psd's default value, `exe`: this PhotoPane. None where there is none.
#[cfg(any(windows, test))]
fn psd_cleanup(command: Option<&str>, ext_default: Option<&str>, exe: &str) -> PsdCleanup {
    // (Windows paths ignore case; one may come with the \\?\ prefix)
    let path = |p: &str| p.trim().trim_start_matches("\\\\?\\").to_lowercase();
    let program = command.and_then(|c| c.trim_start().strip_prefix('"')?.split('"').next());
    let class = program.is_some_and(|p| !p.is_empty() && path(p) == path(exe));
    let names_class = ext_default.is_some_and(|d| d.trim().eq_ignore_ascii_case("PhotoPane.psd"));
    PsdCleanup { class, ext_default: class && names_class }
}

/// Windows: Explorer takes changed file associations and their icons at once, not after a restart.
#[cfg(windows)]
fn associations_changed() {
    notify_associations(0);
}

/// The same, waiting until Explorer has it (SHCNF_FLUSH): for a PhotoPane that quits right after (forget_psd).
#[cfg(windows)]
fn associations_changed_before_exit() {
    const SHCNF_FLUSH: u32 = 0x1000;
    notify_associations(SHCNF_FLUSH);
}

#[cfg(windows)]
fn notify_associations(flags: u32) {
    const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0;
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | flags, std::ptr::null(), std::ptr::null()) };
}

/// An address of the project's page in the system's browser. Only a web page's (is_web_address): nothing else, a file
/// or a program, is opened this way.
fn open_in_browser(url: &str) -> Result<(), String> {
    if !is_web_address(url) {
        return Err("not a web address".into());
    }
    // Windows: the system opens it with the program set for web pages, the whole address as it is. (explorer.exe,
    // given one, opened the page without its query: the report form came without the version and the language.)
    #[cfg(windows)]
    let r = shell_open(url);
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string());
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string());
    r
}

/// Whether an address may go to the system's browser: a web page's (http or https), all of it made of the characters
/// of an address (no spaces, quotes, line breaks or other characters a command line would read).
fn is_web_address(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")) else { return false };
    rest.starts_with(|c: char| c.is_ascii_alphanumeric())
        && url.len() <= 2048
        && url.chars().all(|c| c.is_ascii_alphanumeric() || "-._~:/?#[]@!$&'()*+,;=%".contains(c))
}

/// Windows: an address in the program the system has for it (ShellExecuteW, "open"), as a double-click on a link
/// does. On a thread of its own, its COM apartment set as the shell asks.
#[cfg(windows)]
fn shell_open(url: &str) -> Result<(), String> {
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    const SW_SHOWNORMAL: i32 = 1;
    let file: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
    std::thread::spawn(move || {
        let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        unsafe {
            let com = CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let (window, none) = (std::ptr::null_mut(), std::ptr::null());
            let r = ShellExecuteW(window, verb.as_ptr(), file.as_ptr(), none, none, SW_SHOWNORMAL) as isize;
            // (an instance handle above 32 is success; otherwise an error code)
            let result = if r > 32 { Ok(()) } else { Err(format!("{} ({r})", std::io::Error::last_os_error())) };
            if com >= 0 {
                CoUninitialize();
            }
            result
        }
    })
    .join()
    .unwrap_or_else(|_| Err("the address could not be opened".into()))
}

/// Shows the main window, which starts hidden: the page asks once its first frame is drawn.
#[tauri::command]
fn show_window(window: tauri::WebviewWindow) {
    show_main(&window);
}

fn show_main(window: &tauri::WebviewWindow) {
    if window.is_visible().unwrap_or(false) {
        return;
    }
    // Windows: a window that opens maximized came up with the system's opening animation drawn a little too high
    // (some 25 px at 175 %), and its content then jumped down into place as the animation ended. It is shown
    // without that animation; the window's other animations (minimizing, restoring) are back a moment later.
    #[cfg(windows)]
    let quiet = window.is_maximized().unwrap_or(false) && set_window_animations(window, false);
    let _ = window.show();
    let _ = window.set_focus();
    #[cfg(windows)]
    if quiet {
        let w = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(1));
            set_window_animations(&w, true);
        });
    }
}

#[cfg(windows)]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(hwnd: *mut std::ffi::c_void, attribute: u32, value: *const std::ffi::c_void, size: u32) -> i32;
}

/// Windows: tells Explorer that file associations changed (associate_psd, forget_psd), opens an address in the
/// system's program for it (shell_open), gives the app its taskbar identity (set_taskbar_id), shows a file in
/// Explorer (shell_reveal).
#[cfg(windows)]
#[link(name = "shell32")]
extern "system" {
    fn SHChangeNotify(event_id: i32, flags: u32, item1: *const std::ffi::c_void, item2: *const std::ffi::c_void);
    fn ShellExecuteW(
        hwnd: *mut std::ffi::c_void,
        operation: *const u16,
        file: *const u16,
        parameters: *const u16,
        directory: *const u16,
        show_cmd: i32,
    ) -> *mut std::ffi::c_void;
    fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
    // (shell_reveal: a file's id in the shell made of its path, Explorer opened with that item selected, the id freed)
    fn ILCreateFromPathW(path: *const u16) -> *mut std::ffi::c_void;
    fn SHOpenFolderAndSelectItems(
        folder: *const std::ffi::c_void,
        count: u32,
        items: *const *const std::ffi::c_void,
        flags: u32,
    ) -> i32;
    fn ILFree(id: *mut std::ffi::c_void);
}

/// Windows: the COM apartment of the thread that opens an address (shell_open) or shows a file (shell_reveal).
#[cfg(windows)]
#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(reserved: *mut std::ffi::c_void, coinit: u32) -> i32;
    fn CoUninitialize();
}

/// Windows: the installed PhotoPane's taskbar identity (AppUserModelID), the app's identifier, which both installers
/// also give its shortcuts (the Start menu's and the desktop's). The taskbar takes a window, a pinned shortcut and a
/// shortcut in the Start menu for one app only where they have the same one. Without one of its own, a PhotoPane not
/// started from a shortcut (a double-clicked PSD file, the start after an update) got one the system made up from
/// the program's path: its window stood apart from the pinned PhotoPane, and a pin made from it matched no shortcut.
/// Set before any window opens. Not in the portable version: it is not the installed app (and has no shortcut).
#[cfg(windows)]
#[cfg_attr(debug_assertions, allow(dead_code))]
fn set_taskbar_id(id: &str) {
    let id: Vec<u16> = id.encode_utf16().chain(Some(0)).collect();
    unsafe { SetCurrentProcessExplicitAppUserModelID(id.as_ptr()) };
}

/// Windows: the system's animations of the window (opening, minimizing, restoring) off or back on.
#[cfg(windows)]
fn set_window_animations(window: &tauri::WebviewWindow, on: bool) -> bool {
    const DWMWA_TRANSITIONS_FORCEDISABLED: u32 = 3;
    let Ok(hwnd) = window.hwnd() else { return false };
    let disabled: i32 = if on { 0 } else { 1 };
    unsafe {
        DwmSetWindowAttribute(hwnd.0 as _, DWMWA_TRANSITIONS_FORCEDISABLED, &disabled as *const i32 as *const _, 4) == 0
    }
}

/// The page's access to the computer's fonts (the Local Font Access API), given by PhotoPane itself: the page asks once
/// the user has agreed in PhotoPane's own window (fonts.ts). Windows: left to WebView2, the access was asked a second
/// time, in a window of the web view's own on behalf of "http://tauri.localhost". The web view's profile keeps it, so
/// the page finds it granted from then on; it also replaces a "Block" given in that window before (PhotoPane 0.9.0).
/// macOS and Linux: their web views have no such API (and show every installed font by name), nothing to do.
///
/// Async, off the main thread: the web view is reached on the main thread (with_webview), and WebView2 tells there
/// when it has stored the permission; this waits for that, which the main thread itself could not.
#[tauri::command]
async fn allow_local_fonts(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        let url = window.url().map_err(|e| e.to_string())?;
        let origin = web_origin(&url).ok_or_else(|| format!("no web origin: {url}"))?;
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .with_webview(move |webview| {
                use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS;
                let done = tx.clone();
                let stored = move |result: Result<(), String>| {
                    let _ = done.send(result);
                };
                if let Err(e) = allow_permission_in(&webview.controller(), COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS, &origin, stored) {
                    let _ = tx.send(Err(e.to_string()));
                }
            })
            .map_err(|e| e.to_string())?;
        // (WebView2 answers in a moment. Should it never, the page goes on and the web view asks in its own window,
        // within the few seconds the user's click counts for asking)
        let answer = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(3)));
        answer.await.map_err(|e| e.to_string())?.map_err(|e| format!("no answer from WebView2 ({e})"))?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(())
    }
}

/// The web origin of a page's address, which WebView2 keeps permissions for: its scheme, host and port, as
/// `http://tauri.localhost` (the installed app's page, `http://tauri.localhost/`) or `http://localhost:5178` (`tauri
/// dev`). Only a web page's (http or https) has one.
#[cfg(any(windows, test))]
fn web_origin(url: &tauri::Url) -> Option<String> {
    matches!(url.scheme(), "http" | "https").then(|| url.origin().ascii_serialization())
}

/// Windows: the web view's profile allows `origin` the permission `kind` (the computer's fonts, reading the clipboard),
/// and keeps it, also over a "Block" given before in the web view's own window; `done` gets the outcome once WebView2
/// has stored it (on the main thread, where the web view lives, as this runs). An error here means it was not asked to.
#[cfg(windows)]
fn allow_permission_in(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    kind: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND,
    origin: &str,
    done: impl FnOnce(Result<(), String>) + 'static,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile4, ICoreWebView2_13, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use windows_core::{Interface, HSTRING};
    let handler = webview2_com::SetPermissionStateCompletedHandler::create(Box::new(
        move |result: windows_core::Result<()>| -> windows_core::Result<()> {
            done(result.map_err(|e| e.to_string()));
            Ok(())
        },
    ));
    // SAFETY: plain COM calls on the web view's own interfaces, made on the thread that created it (with_webview runs
    // this on the main thread), each interface holding its own reference while it is used. The origin's string lives
    // until SetPermissionState returns, and WebView2 copies what it keeps; the handler is reference-counted, WebView2
    // holds it until it has called it.
    unsafe {
        let webview = controller.CoreWebView2()?.cast::<ICoreWebView2_13>()?;
        let profile = webview.Profile()?.cast::<ICoreWebView2Profile4>()?;
        profile.SetPermissionState(kind, &HSTRING::from(origin), COREWEBVIEW2_PERMISSION_STATE_ALLOW, &handler)
    }
}

/// Windows: the page reads the clipboard (Edit → Paste, File → New from Clipboard) without WebView2 asking first, in a
/// window of its own on behalf of "http://tauri.localhost": PhotoPane, of which the web view is a part, allows its own
/// page to, and no other. `own` is PhotoPane's own web origin (own_web_origin), worked out from the app's settings,
/// not from the address the web view shows: a page it was taken to could be another site's. The web view's profile is
/// given the permission for that origin, and keeps it; it also replaces a "Block" given in that window before
/// (PhotoPane 0.9.0). A request WebView2 raises all the same (a WebView2 too old to be given it so) is answered for that
/// origin only. Only reading the clipboard; every other request is left to WebView2.
///
/// Once, at setup (with_webview runs it on the main thread, where the web view lives).
#[cfg(windows)]
fn allow_clipboard_read(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    own: String,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2PermissionRequestedEventArgs, COREWEBVIEW2_PERMISSION_KIND,
        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use windows_core::PWSTR;
    let ours = own.clone();
    let handler = webview2_com::PermissionRequestedEventHandler::create(Box::new(
        move |_: Option<ICoreWebView2>, args: Option<ICoreWebView2PermissionRequestedEventArgs>| -> windows_core::Result<()> {
            let Some(args) = args else { return Ok(()) };
            // SAFETY: COM calls on the web view's own interfaces, on its thread (WebView2 raises the event there). The
            // address comes back as a string WebView2 allocated for the caller (CoTaskMemAlloc); take_pwstr copies it
            // and frees it.
            unsafe {
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                if kind != COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ {
                    return Ok(());
                }
                let mut asking = PWSTR::null();
                args.Uri(&mut asking)?;
                if of_web_origin(&webview2_com::take_pwstr(asking), &ours) {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
            }
            Ok(())
        },
    ));
    let mut token = 0i64;
    // SAFETY: as above; WebView2 holds the handler (reference-counted) for as long as the web view lives, and writes
    // the registration's token into `token`, which is not needed again (the handler stays).
    unsafe { controller.CoreWebView2()?.add_PermissionRequested(&handler, &mut token)? };
    // (should the profile not take it, a WebView2 too old for that, the requests are answered as above)
    let _ = allow_permission_in(controller, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, &own, |_| {});
    Ok(())
}

/// Windows: tells the page where files dropped on it are (droppedHandles in desktop.ts), so that Ctrl+S writes back into
/// them. The page gets the files by the web view's own drag and drop, without their paths; Tauri's file drop, which has
/// them, would turn that off, and with it dragging layers within the page. WebView2 tells the path of a file handed
/// back to the app with a message (ICoreWebView2File): the page sends "dropped-files:3" with the files of its third
/// drop, and the "dropped-files" event answers it with 3 and own_files of their paths. Any other message is Tauri's.
///
/// Once, at setup (with_webview runs it on the main thread, where the web view lives).
#[cfg(windows)]
fn answer_dropped_files(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    app: AppHandle,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs,
        ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use windows_core::{Interface, PWSTR};
    let handler = webview2_com::WebMessageReceivedEventHandler::create(Box::new(
        move |_: Option<ICoreWebView2>, args: Option<ICoreWebView2WebMessageReceivedEventArgs>| -> windows_core::Result<()> {
            let Some(args) = args else { return Ok(()) };
            let mut paths: Vec<String> = Vec::new();
            // SAFETY: COM calls on the web view's own interfaces, on its thread (WebView2 raises the event there), each
            // interface holding its own reference while it is used. The strings come back allocated for the caller
            // (CoTaskMemAlloc); take_pwstr copies each and frees it.
            let asked = unsafe {
                let mut message = PWSTR::null();
                args.TryGetWebMessageAsString(&mut message)?;
                let Some(asked) = drop_asked(&webview2_com::take_pwstr(message)) else { return Ok(()) };
                let files = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?.AdditionalObjects()?;
                let mut count = 0u32;
                files.Count(&mut count)?;
                for i in 0..count {
                    let mut path = PWSTR::null();
                    files.GetValueAtIndex(i)?.cast::<ICoreWebView2File>()?.Path(&mut path)?;
                    paths.push(webview2_com::take_pwstr(path));
                }
                asked
            };
            // (off the main thread: the disk they are on may be slow to answer)
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = app.emit("dropped-files", (asked, own_files(paths, &apps_folders())));
            });
            Ok(())
        },
    ));
    let mut token = 0i64;
    // SAFETY: as in allow_clipboard_read: WebView2 holds the handler for as long as the web view lives.
    unsafe { controller.CoreWebView2()?.add_WebMessageReceived(&handler, &mut token) }
}

/// The number of the drop whose files the page asks about with this message; none for any other message.
#[cfg(any(windows, test))]
fn drop_asked(message: &str) -> Option<u32> {
    message.strip_prefix("dropped-files:")?.parse().ok()
}

/// Of files dropped on the window or handed over by the system, the paths of the user's own, each in its place in the
/// list: files that are there, by their whole path, and in none of `apps`, the folders where programs keep their copies
/// (apps_folders). A picture dragged or opened straight out of a web page, a message or an archive comes as a copy made
/// there, removed soon after: a document saved into it would be lost. (Nor is a folder a file.) Asks the disks the files
/// are on, which may take long.
fn own_files(paths: Vec<String>, apps: &[std::path::PathBuf]) -> Vec<Option<String>> {
    // (as the system finds both: a folder may be given by a short name, Windows, or through a link, macOS)
    let real = |p: &std::path::Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let apps: Vec<_> = apps.iter().map(|dir| real(dir)).collect();
    paths
        .into_iter()
        .map(|p| {
            let path = std::path::Path::new(&p);
            let own = path.is_absolute() && path.is_file() && {
                let path = real(path);
                !apps.iter().any(|dir| path.starts_with(dir))
            };
            own.then_some(p)
        })
        .collect()
}

/// Whether each of these files, which the system has handed over, is the user's own (see own_files, and openPaths in
/// desktop.ts). Off the main thread: the disks they are on may be slow to answer.
#[tauri::command(async)]
fn are_own_files(paths: Vec<String>) -> Vec<bool> {
    own_files(paths, &apps_folders()).iter().map(Option::is_some).collect()
}

/// The folders where programs keep the copies they hand over: the system's for temporary files, and their private ones
/// (WINDOWS_APPS, MAC_APPS, LINUX_APPS).
fn apps_folders() -> Vec<std::path::PathBuf> {
    let (home, private) = if cfg!(windows) {
        ("LOCALAPPDATA", WINDOWS_APPS)
    } else {
        ("HOME", if cfg!(target_os = "macos") { MAC_APPS } else { LINUX_APPS })
    };
    let home = std::env::var_os(home).map(std::path::PathBuf::from);
    let private = private.iter().filter_map(|dir| Some(home.as_ref()?.join(dir)));
    std::iter::once(std::env::temp_dir()).chain(private).collect()
}

/// In the user's folder of local app data: the private folders of apps from the Microsoft Store, and where Outlook puts
/// an attachment opened from a letter (the classic one in the system's cache of web files, the new one in its own).
const WINDOWS_APPS: &[&str] = &["Packages", "Microsoft/Windows/INetCache", "Microsoft/Olk"];

/// Where programs keep their own files on a Mac, in the user's home folder: the private folders of sandboxed apps, and
/// those several apps of one maker share (Telegram and WhatsApp keep the pictures received there, Notes its
/// attachments); the attachments of Messages and of Mail; what programs keep only for a while. Not the whole Library:
/// iCloud Drive (Mobile Documents) and other cloud disks (CloudStorage), the user's own files, are in it too.
const MAC_APPS: &[&str] =
    &["Library/Containers", "Library/Group Containers", "Library/Messages", "Library/Mail", "Library/Caches"];

/// On Linux, in the user's home folder: what programs keep only for a while, and the private folders of Flatpak apps.
const LINUX_APPS: &[&str] = &[".cache", ".var/app"];

/// macOS: the paths of the files just dropped on the page, in its order (see own_files, and droppedHandles in
/// desktop.ts). Windows tells them by a message (answer_dropped_files); on Linux none are told.
///
/// Async, off the main thread: the drag is read on it, but not the disks the files are on, which may be slow to answer.
#[tauri::command]
async fn dragged_files(app: AppHandle) -> Vec<Option<String>> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = app.run_on_main_thread(move || {
            let _ = tx.send(mac_drag::files());
        });
        // (not run, it lets go of `tx`: no files)
        let own = tauri::async_runtime::spawn_blocking(move || own_files(rx.recv().unwrap_or_default(), &apps_folders()));
        own.await.unwrap_or_default()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Vec::new()
    }
}

/// PhotoPane's own web origin on Windows, where its page comes from: `tauri dev`'s server (`dev_url`, given only in
/// development), otherwise the app's own protocol, `http://tauri.localhost` (`https://tauri.localhost` where the window
/// is set to use https, `https_scheme`). None for a development address that is no web page's.
#[cfg(any(windows, test))]
fn own_web_origin(dev_url: Option<&tauri::Url>, https_scheme: bool) -> Option<String> {
    match dev_url {
        Some(url) => web_origin(url),
        None => Some(if https_scheme { "https://tauri.localhost" } else { "http://tauri.localhost" }.to_string()),
    }
}

/// Whether `address` (the one WebView2 names for a request) is of the web origin `origin`. An address that is no web
/// page's (no origin) never is.
#[cfg(any(windows, test))]
fn of_web_origin(address: &str, origin: &str) -> bool {
    tauri::Url::parse(address).ok().as_ref().and_then(web_origin).is_some_and(|o| o == origin)
}

/// What the system clipboard holds, for File → New's preset of the size of the picture in it (newDocDialog in
/// docdialogs.ts): a picture and its size (none where it could not be decoded), text ("other"), or neither
/// ("nothing"). PhotoPane reads it itself: the web views of macOS and Linux show a Paste button of their own before the
/// page may read the clipboard, and WebView2 asked for permission. An error: the clipboard could not be read (another
/// program holding it, none to be had).
///
/// Async, off the main thread: the picture is decoded in full to tell its size (a large one takes a few tenths of a
/// second), and the program that holds the clipboard may be PhotoPane's own web view, which hands it over on the main
/// thread.
#[tauri::command]
async fn clipboard_image_size() -> Result<serde_json::Value, String> {
    let read = tauri::async_runtime::spawn_blocking(|| -> Result<serde_json::Value, String> {
        let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        let image = clipboard.get_image().map(|image| (image.width, image.height));
        clipboard_answer(image, || clipboard.get_text())
    });
    read.await.map_err(|e| e.to_string())?
}

/// The answer of clipboard_image_size: `image`, the size of the clipboard's picture or why there is none; `text`, read
/// only where there is no picture, whether the clipboard holds text instead. A picture that could not be decoded
/// (some programs put one there in a form the decoder does not take) is still a picture, of a size not known: the page
/// reads it itself when asked to.
fn clipboard_answer(
    image: Result<(usize, usize), arboard::Error>,
    text: impl FnOnce() -> Result<String, arboard::Error>,
) -> Result<serde_json::Value, String> {
    match image {
        Ok((width, height)) => Ok(serde_json::json!({ "kind": "image", "width": width, "height": height })),
        Err(arboard::Error::ConversionFailure) => Ok(serde_json::json!({ "kind": "image" })),
        Err(arboard::Error::ContentNotAvailable) => match text() {
            Ok(_) => Ok(serde_json::json!({ "kind": "other" })),
            Err(arboard::Error::ContentNotAvailable) => Ok(serde_json::json!({ "kind": "nothing" })),
            Err(e) => Err(e.to_string()),
        },
        Err(e) => Err(e.to_string()),
    }
}

// The page-opening commands run off the main thread ("async"): the window does not wait while the system starts the
// browser.

/// Help → About: the source code page in the system's browser (this one address only; the page asks no other).
#[tauri::command(async)]
fn open_source_page() -> Result<(), String> {
    open_in_browser("https://github.com/sokoloff-rv/photopane")
}

/// Help → About: the support page in the system's browser (this one address only; the page asks no other).
#[tauri::command(async)]
fn open_support_page() -> Result<(), String> {
    open_in_browser("https://boosty.to/sokoloff_rv/donate")
}

/// The update window's «What's new»: the release page of a version in the system's browser.
#[tauri::command(async)]
fn open_release_page(version: String) -> Result<(), String> {
    open_in_browser(&release_page(&version).ok_or("bad version")?)
}

/// The release page of a version (letters, digits, dots and hyphens only, as in 0.9.0-beta.1).
fn release_page(version: &str) -> Option<String> {
    let allowed = |c: char| c.is_ascii_alphanumeric() || c == '.' || c == '-';
    (!version.is_empty() && version.chars().all(allowed))
        .then(|| format!("https://github.com/sokoloff-rv/photopane/releases/tag/v{version}"))
}

/// Help → Report a Problem: the site's report page in the system's browser, with the query the page made.
#[tauri::command(async)]
fn open_report_page(query: String) -> Result<(), String> {
    open_in_browser(&report_page(&query).ok_or("bad query")?)
}

/// The report page with its query, all of it (the version, the system, the language: letters, digits and . - _ = &
/// only, so the address stays this page).
fn report_page(query: &str) -> Option<String> {
    let allowed = |c: char| c.is_ascii_alphanumeric() || ".-_=&".contains(c);
    (!query.is_empty() && query.len() <= 200 && query.chars().all(allowed))
        .then(|| format!("https://photopane.net/report?{query}"))
}

/// A tab's menu, Show in Explorer (Reveal in Finder, Show in Folder): the system's file manager opened at the folder
/// of a picture's file, the file selected in it (Linux: the folder opened). Only for a file that is there
/// (revealed_file): for one that is not, the error is REVEAL_GONE, which the page tells apart from the file manager
/// failing to show a file that is there (on Windows, a path longer than the shell takes). The path is never part of
/// a command line: on Windows it is turned into the shell's own id of the file, on macOS and Linux it is one argument
/// of the program started, as it is.
#[tauri::command(async)]
fn reveal_file(path: String) -> Result<(), String> {
    let file = revealed_file(&path).ok_or(REVEAL_GONE)?;
    #[cfg(windows)]
    let r = shell_reveal(&file);
    #[cfg(not(windows))]
    let r = {
        let (program, args) = reveal_command(&file, cfg!(target_os = "macos")).ok_or("the file has no folder")?;
        let mut command = std::process::Command::new(program);
        command.args(args);
        launched(command, std::time::Duration::from_secs(2))
    };
    r
}

/// A program started (the file manager's launcher, `open` or `xdg-open`), and how it went as far as is known within
/// `wait`: an error when it could not start or ended with a failure then (xdg-open with nothing to open folders with);
/// still running then, it counts as done. It is waited for to the end on a thread of its own, whenever that is, so
/// that no finished process is left behind unreaped.
#[cfg(any(not(windows), test))]
fn launched(mut command: std::process::Command, wait: std::time::Duration) -> Result<(), String> {
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(child.wait());
    });
    match rx.recv_timeout(wait) {
        Ok(Ok(status)) if !status.success() => Err(format!("the file manager could not be opened ({status})")),
        Ok(Err(e)) => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// reveal_file's error for a path that names no file on this computer (moved, renamed or deleted since it was opened):
/// the page says so (tabs.ts).
const REVEAL_GONE: &str = "gone";

/// The file a path names, when it may be shown in the file manager: a whole path (not one read from the folder the
/// app happens to run in), without a NUL, of a file that exists (not a folder, nor a file moved or deleted since).
fn revealed_file(path: &str) -> Option<std::path::PathBuf> {
    let file = std::path::Path::new(path);
    (!path.contains('\0') && file.is_absolute() && file.is_file()).then(|| file.to_path_buf())
}

/// What shows a file in the file manager on macOS and Linux: the program and its arguments. macOS: Finder opens the
/// folder with the file selected (`open -R`). Linux: the folder is opened in the program the system has for folders
/// (nothing selects a file in every file manager). The path is an argument of its own, whatever characters it has.
#[cfg(any(not(windows), test))]
fn reveal_command(file: &std::path::Path, mac: bool) -> Option<(&'static str, Vec<std::ffi::OsString>)> {
    if mac {
        return Some(("open", vec!["-R".into(), file.as_os_str().to_os_string()]));
    }
    let folder = file.parent().filter(|p| !p.as_os_str().is_empty())?;
    Some(("xdg-open", vec![folder.as_os_str().to_os_string()]))
}

/// Windows: Explorer opened at a file's folder, the file selected (SHOpenFolderAndSelectItems). The path goes to the
/// shell as it is and comes back as the shell's id of the file, so nothing in it is read as a command line: spaces,
/// commas, quotes, letters of any alphabet (`explorer.exe /select,` splits its argument at commas and quotes, and
/// opens the Documents folder when it cannot read it). An Explorer window already open at that folder is used. On a
/// thread of its own, its COM apartment set as the shell asks.
#[cfg(windows)]
fn shell_reveal(file: &std::path::Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
    let path = shell_path(file.as_os_str().encode_wide());
    std::thread::spawn(move || unsafe {
        let com = CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        let item = ILCreateFromPathW(path.as_ptr());
        let result = if item.is_null() {
            Err("the file was not found".to_string())
        } else {
            // (no items listed: the id is the file's own, its folder is opened and it is the one selected)
            let r = SHOpenFolderAndSelectItems(item, 0, std::ptr::null(), 0);
            ILFree(item);
            if r >= 0 {
                Ok(())
            } else {
                Err(format!("the folder could not be opened ({r:#010x})"))
            }
        };
        if com >= 0 {
            CoUninitialize();
        }
        result
    })
    .join()
    .unwrap_or_else(|_| Err("the folder could not be opened".into()))
}

/// A path as the Windows shell reads it: UTF-16 with backslashes only (a path given with `/` is not found), ended
/// with a zero.
#[cfg(any(windows, test))]
fn shell_path(path: impl Iterator<Item = u16>) -> Vec<u16> {
    path.map(|c| if c == u16::from(b'/') { u16::from(b'\\') } else { c }).chain(Some(0)).collect()
}

/// Whether quitting would lose anything (a picture with unsaved changes, a tool's work under way), as the page says
/// each time it changes (reportUnsaved in desktop.ts): macOS asks whether to quit and wants the answer at once
/// (mac_quit).
static UNSAVED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn set_unsaved(unsaved: bool) {
    UNSAVED.store(unsaved, Ordering::Relaxed);
}

/// macOS: quitting (⌘Q and PhotoPane → Quit, Quit in the Dock, logging out or shutting down) ended PhotoPane at once,
/// without the question about unsaved work: AppKit asks the app's delegate (tao's) whether to quit, and it has no
/// answer of its own, so neither a window nor the app hears of it. One is added. With nothing unsaved PhotoPane quits
/// at once, as before. Otherwise it stays, and the main window is asked to close, as its close button does: the page
/// asks about the unsaved pictures (onCloseRequested in app.ts) and may stay open; once the window is gone PhotoPane
/// exits, as it does when the window is closed. (A logout or shutdown then stops at PhotoPane, as at any app that
/// asks about unsaved work.)
#[cfg(target_os = "macos")]
mod mac_quit {
    use std::ffi::{c_char, c_void, CStr};
    use std::sync::OnceLock;
    use tauri::{AppHandle, Manager};

    pub type Id = *mut c_void;
    pub type Sel = *const c_void;

    /// NSApplicationTerminateReply: stay, quit now
    const NS_TERMINATE_CANCEL: usize = 0;
    const NS_TERMINATE_NOW: usize = 1;

    #[link(name = "objc")]
    extern "C" {
        pub fn objc_getClass(name: *const c_char) -> Id;
        fn object_getClass(object: Id) -> Id;
        pub fn sel_registerName(name: *const c_char) -> Sel;
        fn class_addMethod(class: Id, name: Sel, imp: *const c_void, types: *const c_char) -> u8;
        pub fn objc_msgSend();
    }

    static APP: OnceLock<AppHandle> = OnceLock::new();

    /// `[receiver selector]`, a method without arguments that returns an object. Main thread only.
    fn send(receiver: Id, selector: &CStr) -> Id {
        unsafe {
            let f: unsafe extern "C" fn(Id, Sel) -> Id =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            f(receiver, sel_registerName(selector.as_ptr()))
        }
    }

    /// Gives the app's delegate `applicationShouldTerminate:`. Called once, at setup (on the main thread).
    pub fn install(app: &AppHandle) {
        let _ = APP.set(app.clone());
        let ns_app = send(unsafe { objc_getClass(c"NSApplication".as_ptr()) }, c"sharedApplication");
        if ns_app.is_null() {
            return;
        }
        let delegate = send(ns_app, c"delegate");
        if delegate.is_null() {
            return;
        }
        let imp = (should_terminate as extern "C" fn(Id, Sel, Id) -> usize) as *const c_void;
        // (added to the delegate's class; should tao ever answer it itself, its own answer stays)
        unsafe {
            class_addMethod(
                object_getClass(delegate),
                sel_registerName(c"applicationShouldTerminate:".as_ptr()),
                imp,
                c"Q@:@".as_ptr(),
            );
        }
    }

    /// `- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender`
    extern "C" fn should_terminate(_this: Id, _cmd: Sel, _sender: Id) -> usize {
        if !super::UNSAVED.load(std::sync::atomic::Ordering::Relaxed) {
            return NS_TERMINATE_NOW;
        }
        match APP.get() {
            Some(app) if close_main(app) => NS_TERMINATE_CANCEL,
            _ => NS_TERMINATE_NOW,
        }
    }

    /// Asks the main window to close; false when there is none to ask (PhotoPane then just quits).
    fn close_main(app: &AppHandle) -> bool {
        let Some(window) = app.get_webview_window("main") else { return false };
        if window.close().is_err() {
            return false;
        }
        // A quit from the Dock may come while the window is minimized, PhotoPane hidden or another app in front. When
        // the page asks about unsaved work, the window is still there a moment later: it is brought forward, so the
        // question is seen (one that closes at once is not shown first).
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(400));
            let Some(window) = app.get_webview_window("main") else { return };
            let out_of_sight = window.is_minimized().unwrap_or(false)
                || !window.is_visible().unwrap_or(true)
                || !window.is_focused().unwrap_or(true);
            if out_of_sight {
                let _ = app.show();
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                // (focus asked while the window is still coming back from the Dock is not taken: once more after)
                std::thread::sleep(std::time::Duration::from_millis(500));
                let _ = window.set_focus();
            }
        });
        true
    }
}

/// macOS: the files of the last drag, from its pasteboard, which keeps them until the next drag begins. The web view
/// makes the page's list of dropped files from the same names in the same order (and, as here, not from a drag that
/// only promises files: a picture out of Photos or a web page, which it has written into a temporary folder).
#[cfg(target_os = "macos")]
mod mac_drag {
    use super::mac_quit::{objc_getClass, objc_msgSend, sel_registerName, Id, Sel};
    use std::ffi::{c_char, CStr};

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        static NSPasteboardNameDrag: Id;
        static NSFilenamesPboardType: Id;
        static NSFilesPromisePboardType: Id;
    }

    /// `[receiver selector: argument]`, a method that returns an object (or nil), a number or a BOOL. Main thread only.
    unsafe fn send<A, R>(receiver: Id, selector: &CStr, argument: A) -> R {
        let f: unsafe extern "C" fn(Id, Sel, A) -> R = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        f(receiver, sel_registerName(selector.as_ptr()), argument)
    }

    /// Their paths; none when what was dragged is no files. Main thread only.
    pub fn files() -> Vec<String> {
        // SAFETY: plain Objective-C calls with each method's own arguments and results; a message to nil gives nil (or
        // 0), and the objects are used at once, before the run loop's pool lets them go.
        unsafe {
            let array = objc_getClass(c"NSArray".as_ptr());
            let board: Id = send(objc_getClass(c"NSPasteboard".as_ptr()), c"pasteboardWithName:", NSPasteboardNameDrag);
            let promises: Id = send(array, c"arrayWithObject:", NSFilesPromisePboardType);
            let promised: Id = send(board, c"availableTypeFromArray:", promises);
            let names: Id = send(board, c"propertyListForType:", NSFilenamesPboardType);
            // (nil where there are none; whatever else a program has put there is not counted as an array)
            let listed: u8 = send(names, c"isKindOfClass:", array);
            if !promised.is_null() || listed == 0 {
                return Vec::new();
            }
            let count: unsafe extern "C" fn(Id, Sel) -> usize = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let text: unsafe extern "C" fn(Id, Sel) -> *const c_char = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            (0..count(names, sel_registerName(c"count".as_ptr())))
                .map(|i| {
                    let path = text(send(names, c"objectAtIndex:", i), sel_registerName(c"UTF8String".as_ptr()));
                    if path.is_null() { String::new() } else { CStr::from_ptr(path).to_string_lossy().into_owned() }
                })
                .collect()
        }
    }
}

fn main() {
    // Windows: the MSI's uninstaller (FORGET_PSD) wants only that done, before anything starts
    #[cfg(windows)]
    {
        let mut args = std::env::args_os().skip(1);
        if args.next().is_some_and(|a| a.as_os_str() == std::ffi::OsStr::new(FORGET_PSD)) {
            let classes = args.next().map(|a| a.to_string_lossy().into_owned());
            forget_psd(forget_psd_classes(classes.as_deref()));
            return;
        }
    }
    // (the folder the launch was made in, before anything may change it: files named relative to it, see files_in)
    let _ = launch_dir();
    let mut context = tauri::generate_context!();
    // The portable version: the app's folders (config, data and local data, its cache and logs below) are "PhotoPane
    // Data", and what resolves through them follows: the web view's storage (settings, downloaded AI models, fonts;
    // the web view's data folder is the local data one on Windows), the window's place (the window-state plugin).
    if let Some(dir) = portable_dir() {
        context.config_mut().app.app_directories_override =
            Some(tauri::utils::config::AppDirectoriesOverride::Root(dir.clone()));
    }
    // (the installed app's build, not one run from the source by `tauri dev`)
    #[cfg(all(windows, not(debug_assertions)))]
    if portable_dir().is_none() {
        set_taskbar_id(&context.config().identifier);
    }
    tauri::Builder::default()
        .manage(OpenedFiles::default())
        // a second launch (a file opened from Explorer while PhotoPane runs) brings this window forward and
        // opens the file here (a relative path is the second launch's: made whole in the folder it was made in)
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            open_files(app, files_in(args, Some(std::path::Path::new(&cwd))));
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        // updates from the GitHub releases (latest.json of the newest published one), signed: see tauri.conf.json
        .plugin(tauri_plugin_updater::Builder::new().build())
        // (to start again after an update, macOS and Linux)
        .plugin(tauri_plugin_process::init())
        // the window opens where and as large as it was closed (also maximized). It starts hidden (tauri.conf.json)
        // and is put in place while hidden; the page shows it once its first frame is drawn. Shown at once, it
        // came up white at the default size, then moved, then maximized.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN)
                .build(),
        )
        .setup(|app| {
            // should the page never show the window (a script that failed), it is shown anyway
            if let Some(w) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    show_main(&w);
                });
            }
            // (the installed app: the portable one registers nothing)
            #[cfg(windows)]
            if portable_dir().is_none() {
                std::thread::spawn(refresh_psd_icon);
            }
            // PhotoPane's own page reads the clipboard without WebView2 asking first (see allow_clipboard_read)
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                let config = app.config();
                let dev_url = config.build.dev_url.as_ref().filter(|_| tauri::is_dev());
                let https_scheme = config.app.windows.iter().any(|c| c.label == "main" && c.use_https_scheme);
                if let Some(own) = own_web_origin(dev_url, https_scheme) {
                    let _ = w.with_webview(move |webview| {
                        let _ = allow_clipboard_read(&webview.controller(), own);
                    });
                }
            }
            // the page asks where the files dropped on it are (see answer_dropped_files)
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                let _ = w.with_webview(move |webview| {
                    let _ = answer_dropped_files(&webview.controller(), handle);
                });
            }
            // quitting asks about unsaved work, as closing the window does
            #[cfg(target_os = "macos")]
            mac_quit::install(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![startup_files, is_portable, associate_psd, show_window, open_source_page, open_support_page, open_release_page, open_report_page, set_unsaved, allow_local_fonts, clipboard_image_size, reveal_file, dragged_files, are_own_files, web_view_version])
        .build(context)
        .expect("error while building PhotoPane")
        .run(|_app, _event| {
            // macOS: files opened from Finder arrive as an event (the one PhotoPane is started with too, before the
            // page is loaded)
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                let files: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                open_files(_app, files);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pages_the_app_opens_are_web_addresses_with_all_their_query() {
        let query = "lang=ru&version=0.9.0-beta.67.947f01a&os=windows-11&app=desktop";
        let report = report_page(query).unwrap();
        assert_eq!(report, format!("https://photopane.net/report?{query}"));
        let release = release_page("0.9.0-beta.1").unwrap();
        assert_eq!(release, "https://github.com/sokoloff-rv/photopane/releases/tag/v0.9.0-beta.1");
        let (source, support) = ("https://github.com/sokoloff-rv/photopane", "https://boosty.to/sokoloff_rv/donate");
        for url in [report.as_str(), release.as_str(), source, support] {
            assert!(is_web_address(url), "{url}");
        }
    }

    #[test]
    fn a_query_or_version_that_would_change_the_address_is_refused() {
        let long = "a".repeat(201);
        for query in ["", "lang=ru#x", "a=b c", "a=\"b\"", "a=b/../x", "a=%41", "a=b?c", long.as_str()] {
            assert_eq!(report_page(query), None, "{query}");
        }
        for version in ["", "0.9.0/../../x", "0.9.0 x", "0.9.0?x", "v0.9.0\""] {
            assert_eq!(release_page(version), None, "{version}");
        }
    }

    #[test]
    fn only_web_addresses_go_to_the_system() {
        for url in ["https://example.com", "http://example.com/a?b=c&d=e#f", "https://a.b/%20x"] {
            assert!(is_web_address(url), "{url}");
        }
        for url in [
            "",
            "https://",
            "https:///etc",
            "file:///C:/Windows/System32/calc.exe",
            r"C:\Windows\System32\calc.exe",
            r"\\server\share\x.exe",
            "calc.exe",
            "ms-settings:display",
            "javascript:alert(1)",
            "HTTPS://EXAMPLE.COM",
            " https://example.com",
            "https://example.com/a b",
            "https://example.com/\"&calc",
            "https://example.com/a\nb",
            "https://example.com/a^b|c",
            "https://example.com/<x>",
            r"https://example.com\x",
            "https://пример.рф",
        ] {
            assert!(!is_web_address(url), "{url}");
        }
        assert!(!is_web_address(&format!("https://example.com/{}", "a".repeat(2048))));
    }

    #[test]
    fn fonts_are_allowed_for_the_pages_web_origin_only() {
        let origin = |url: &str| web_origin(&url.parse().unwrap());
        // the installed app's page, `tauri dev`'s
        assert_eq!(origin("http://tauri.localhost/").as_deref(), Some("http://tauri.localhost"));
        assert_eq!(origin("http://tauri.localhost/index.html?x=1#y").as_deref(), Some("http://tauri.localhost"));
        assert_eq!(origin("https://tauri.localhost/").as_deref(), Some("https://tauri.localhost"));
        assert_eq!(origin("http://localhost:5178/").as_deref(), Some("http://localhost:5178"));
        // (the default port and the host's case as the browser writes them)
        assert_eq!(origin("HTTP://Tauri.LocalHost:80/").as_deref(), Some("http://tauri.localhost"));
        for url in ["tauri://localhost", "file:///C:/PhotoPane/index.html", "about:blank", "data:text/html,x"] {
            assert_eq!(origin(url), None, "{url}");
        }
    }

    #[test]
    fn photopanes_own_web_origin_comes_from_its_settings() {
        // the installed app's page: the app's own protocol, http or https as the window is set
        assert_eq!(own_web_origin(None, false).as_deref(), Some("http://tauri.localhost"));
        assert_eq!(own_web_origin(None, true).as_deref(), Some("https://tauri.localhost"));
        // `tauri dev`: its server
        let dev: tauri::Url = "http://localhost:5178/".parse().unwrap();
        assert_eq!(own_web_origin(Some(&dev), false).as_deref(), Some("http://localhost:5178"));
        assert_eq!(own_web_origin(Some(&dev), true).as_deref(), Some("http://localhost:5178"));
        let file: tauri::Url = "file:///C:/PhotoPane/index.html".parse().unwrap();
        assert_eq!(own_web_origin(Some(&file), false), None);
    }

    #[test]
    fn the_clipboard_is_allowed_to_photopanes_own_web_origin_only() {
        let own = "http://tauri.localhost";
        // any address of PhotoPane's own page
        for asking in ["http://tauri.localhost/", "http://tauri.localhost", "http://tauri.localhost/index.html?x=1#y", "HTTP://Tauri.LocalHost:80/a"] {
            assert!(of_web_origin(asking, own), "{asking}");
        }
        assert!(of_web_origin("http://localhost:5178/index.html", "http://localhost:5178"));
        // another site (one the web view was taken to, a frame within the page), scheme or port
        for asking in [
            "https://tauri.localhost/",
            "http://tauri.localhost.example.com/",
            "http://tauri.localhost:8080/",
            "http://localhost/",
            "https://example.com/",
            "http://example.com/http://tauri.localhost/",
        ] {
            assert!(!of_web_origin(asking, own), "{asking}");
        }
        assert!(!of_web_origin("http://localhost:5179/", "http://localhost:5178"));
        // no web origin: never
        for asking in ["about:blank", "data:text/html,x", "file:///C:/PhotoPane/index.html", "tauri://localhost", "", "not an address"] {
            assert!(!of_web_origin(asking, own), "{asking}");
        }
    }

    #[test]
    fn the_clipboard_answer_tells_a_picture_text_and_nothing_apart() {
        use arboard::Error;
        use serde_json::json;
        let no_text = || -> Result<String, Error> { Err(Error::ContentNotAvailable) };
        let text = || -> Result<String, Error> { Ok("words".into()) };
        // a picture: its size, the text not read
        let unread = || -> Result<String, Error> { panic!("text read where there is a picture") };
        assert_eq!(clipboard_answer(Ok((250, 40)), unread), Ok(json!({ "kind": "image", "width": 250, "height": 40 })));
        assert_eq!(clipboard_answer(Err(Error::ContentNotAvailable), text), Ok(json!({ "kind": "other" })));
        assert_eq!(clipboard_answer(Err(Error::ContentNotAvailable), no_text), Ok(json!({ "kind": "nothing" })));
        // a picture that could not be decoded: a picture all the same, its size not known (the text not read)
        assert_eq!(clipboard_answer(Err(Error::ConversionFailure), unread), Ok(json!({ "kind": "image" })));
        // not read (held by another program, no clipboard to be had): an error, whatever the text
        assert!(clipboard_answer(Err(Error::ClipboardOccupied), text).is_err());
        assert!(clipboard_answer(Err(Error::ClipboardNotSupported), no_text).is_err());
        assert!(clipboard_answer(Err(Error::ContentNotAvailable), || Err(Error::ClipboardOccupied)).is_err());
    }

    #[test]
    fn uninstalling_removes_the_psd_registration_that_opens_this_photopane() {
        let exe = r"C:\Users\Роман\AppData\Local\PhotoPane\PhotoPane.exe";
        let command = r#""C:\Users\Роман\AppData\Local\PhotoPane\PhotoPane.exe" "%1""#;
        let all = PsdCleanup { class: true, ext_default: true };
        assert_eq!(psd_cleanup(Some(command), Some("PhotoPane.psd"), exe), all);
        // (paths in another case, the \\?\ prefix)
        assert_eq!(psd_cleanup(Some(command.to_uppercase().as_str()), Some("photopane.PSD"), exe), all);
        assert_eq!(psd_cleanup(Some(command), Some("PhotoPane.psd"), &format!(r"\\?\{exe}")), all);
        // .psd's default names another program's class: it stays, the class goes
        let class_only = PsdCleanup { class: true, ext_default: false };
        assert_eq!(psd_cleanup(Some(command), Some("PSD Document"), exe), class_only);
        assert_eq!(psd_cleanup(Some(command), None, exe), class_only);
    }

    #[test]
    fn the_uninstaller_works_in_the_users_file_classes_and_only_a_tests_key_replaces_them() {
        assert_eq!(forget_psd_classes(None), r"Software\Classes");
        let test_key = r"Software\PhotoPaneDesktopTest-1234-5678\named\Classes";
        assert_eq!(forget_psd_classes(Some(test_key)), test_key);
        let others = ["", r"Software\PhotoPaneDesktopTest-", r"Software\Classes\x", r"Software\Microsoft", r"Software"];
        for other in others {
            assert_eq!(forget_psd_classes(Some(other)), r"Software\Classes", "{other}");
        }
    }

    #[test]
    fn another_photopanes_or_programs_psd_registration_stays() {
        let exe = r"C:\Program Files\PhotoPane\PhotoPane.exe";
        let none = PsdCleanup { class: false, ext_default: false };
        for command in [
            r#""C:\Users\R\AppData\Local\PhotoPane\PhotoPane.exe" "%1""#,
            r#""C:\Program Files\PhotoPane\PhotoPane.exe.old" "%1""#,
            r#""C:\Program Files\Other\Other.exe" "%1""#,
            r"C:\Program Files\PhotoPane\PhotoPane.exe %1",
            r#""" "%1""#,
            "",
        ] {
            assert_eq!(psd_cleanup(Some(command), Some("PhotoPane.psd"), exe), none, "{command}");
        }
        assert_eq!(psd_cleanup(None, Some("PhotoPane.psd"), exe), none);
    }

    #[test]
    fn only_a_file_that_is_there_is_shown_in_the_file_manager() {
        // (the test's own program: a file that surely exists, by its whole path)
        let exe = std::env::current_exe().unwrap();
        let path = exe.to_str().unwrap();
        assert_eq!(revealed_file(path), Some(exe.clone()));
        let folder = exe.parent().unwrap().to_str().unwrap();
        let gone = format!("{path}.no-such-file");
        let name = exe.file_name().unwrap().to_str().unwrap();
        let with_nul = format!("{path}\0.png");
        for refused in ["", ".", name, "photo.png", "../photo.png", folder, gone.as_str(), with_nul.as_str()] {
            assert_eq!(revealed_file(refused), None, "{refused}");
        }
    }

    #[test]
    fn a_file_that_is_not_there_is_reported_gone_before_the_file_manager_is_asked() {
        let exe = std::env::current_exe().unwrap();
        let gone = format!("{}.no-such-file", exe.to_str().unwrap());
        assert_eq!(reveal_file(gone), Err(REVEAL_GONE.to_string()));
        assert_eq!(reveal_file("photo.png".into()), Err(REVEAL_GONE.to_string()));
        assert_eq!(reveal_file(exe.parent().unwrap().to_str().unwrap().into()), Err(REVEAL_GONE.to_string()));
    }

    #[test]
    fn the_page_asks_about_a_drops_files_by_its_number() {
        assert_eq!(drop_asked("dropped-files:3"), Some(3));
        for other in ["", "dropped-files", "dropped-files:", "dropped-files:x", "dropped-files:-1", "files:3", r#"{"cmd":"dropped-files:3"}"#] {
            assert_eq!(drop_asked(other), None, "{other}");
        }
    }

    #[test]
    fn of_dropped_files_only_the_users_own_are_told_each_in_its_place() {
        let dir = std::env::temp_dir().join(format!("photopane-drop-{}", std::process::id()));
        let (temp, private) = (dir.join("local").join("temp"), dir.join("local").join("packages"));
        // (the user's own folders are not told by their names: one called as the temporary one, one whose name starts so)
        let own = [dir.join("Мой файл, 1.psd"), dir.join("photos").join("temp").join("b.png"), dir.join("local").join("temperature").join("c.png")];
        let copies = [temp.join("d.png"), temp.join("7zE1").join("e.png"), private.join("a.store.app").join("TempState").join("f.png")];
        for f in own.iter().chain(&copies) {
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, b"x").unwrap();
        }
        let text = |p: &std::path::Path| p.to_string_lossy().into_owned();
        let up = text(&dir.join("photos").join("..").join("local").join("temp").join("d.png"));
        let mut dropped: Vec<String> = own.iter().zip(&copies).flat_map(|(o, c)| [text(o), text(c)]).collect();
        dropped.extend([text(&dir), text(&dir.join("gone.png")), String::new(), "photo.png".into(), up]);
        // (a folder that is not there takes nothing away)
        let told = own_files(dropped, &[temp, private, dir.join("no such")]);
        let _ = std::fs::remove_dir_all(&dir);
        let own = own.each_ref().map(|f| Some(text(f)));
        assert_eq!(told[..6], [own[0].clone(), None, own[1].clone(), None, own[2].clone(), None]);
        assert_eq!(told[6..], [None, None, None, None, None]);
    }

    #[test]
    fn programs_keep_their_copies_in_the_temporary_folder_and_their_private_ones() {
        let folders = apps_folders();
        assert_eq!(folders[0], std::env::temp_dir());
        let (private, count) = if cfg!(windows) {
            (r"\AppData\Local\Packages", WINDOWS_APPS.len())
        } else if cfg!(target_os = "macos") {
            ("/Library/Containers", MAC_APPS.len())
        } else {
            ("/.cache", LINUX_APPS.len())
        };
        assert!(folders[1].is_absolute() && folders[1].to_string_lossy().ends_with(private), "{folders:?}");
        assert_eq!(folders.len(), 1 + count);
    }

    #[test]
    fn a_file_the_system_hands_over_out_of_a_programs_folder_is_not_the_users_own() {
        let dir = std::env::temp_dir().join(format!("photopane-handed-{}", std::process::id()));
        let put = |folder: &str| {
            let file = dir.join(folder).join("photo.png");
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, b"x").unwrap();
            file.to_string_lossy().into_owned()
        };
        let files = [
            "Microsoft/Windows/INetCache/Content.Outlook/A1B2C3D4",
            "Microsoft/Olk/Attachments/ooa-1",
            ".cache/evolution/tmp",
            ".var/app/org.telegram.desktop/data",
            "Microsoft/Windows/Themes",
            "Pictures",
        ]
        .map(put);
        let apps: Vec<_> = WINDOWS_APPS.iter().chain(LINUX_APPS).map(|folder| dir.join(folder)).collect();
        let own = own_files(files.to_vec(), &apps);
        // (this test's folder itself is in the system's temporary one)
        let handed = are_own_files(files.to_vec());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(own.iter().map(Option::is_some).collect::<Vec<_>>(), [false, false, false, false, true, true]);
        assert_eq!(handed, [false; 6]);
    }

    #[test]
    fn on_a_mac_pictures_kept_by_programs_are_not_the_users_own_and_those_on_cloud_disks_are() {
        let home = std::env::temp_dir().join(format!("photopane-mac-home-{}", std::process::id()));
        let apps: Vec<_> = MAC_APPS.iter().map(|dir| home.join(dir)).collect();
        let put = |dir: &str| {
            let file = home.join(dir).join("photo.jpg");
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, b"x").unwrap();
            file.to_string_lossy().into_owned()
        };
        let kept = [
            "Library/Group Containers/6N38VWS5BX.ru.keepcoder.Telegram/stable/account-1/postbox/media",
            "Library/Group Containers/group.net.whatsapp.WhatsApp.shared/Message/Media",
            "Library/Messages/Attachments/0a/10",
            "Library/Containers/com.apple.mail/Data/Library/Mail Downloads",
            "Library/Mail/V10/Attachments",
            "Library/Caches/some.program",
        ]
        .map(put);
        let own = [
            "Pictures",
            "Desktop/Library/Messages",
            "Library/Mobile Documents/com~apple~CloudDocs",
            "Library/CloudStorage/Dropbox",
        ]
        .map(put);
        let of_kept = own_files(kept.to_vec(), &apps);
        let of_own = own_files(own.to_vec(), &apps);
        let _ = std::fs::remove_dir_all(&home);
        assert_eq!(of_kept, vec![None; kept.len()]);
        assert_eq!(of_own, own.map(Some));
    }

    #[test]
    fn a_file_named_by_a_relative_path_is_found_in_the_folder_the_launch_was_made_in() {
        use std::path::Path;
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<String>>();
        let dir = std::env::temp_dir();
        assert!(dir.is_absolute());
        let whole = dir.join("whole.png").to_string_lossy().into_owned();
        let got = files_in(args(&["PhotoPane", "photo.png", "--flag", whole.as_str(), "sub/b c.psd"]), Some(dir.as_path()));
        let expected = [dir.join("photo.png"), dir.join(&whole), dir.join("sub/b c.psd")].map(|p| p.to_string_lossy().into_owned());
        assert_eq!(got, expected);
        assert!(got.iter().all(|f| Path::new(f).is_absolute()), "{got:?}");
        // a whole path stays as it was given
        assert_eq!(got[1], whole);
        // no folder known, or an empty one: as given
        assert_eq!(files_in(args(&["PhotoPane", "photo.png"]), None), ["photo.png"]);
        assert_eq!(files_in(args(&["PhotoPane", "photo.png"]), Some(Path::new(""))), ["photo.png"]);
        assert!(files_in(args(&["PhotoPane"]), Some(dir.as_path())).is_empty());

        // the file so found is one the file manager can show (revealed_file wants a whole path)
        let name = format!("photopane-relative-{}.png", std::process::id());
        let file = dir.join(&name);
        std::fs::write(&file, b"x").unwrap();
        let found = files_in(args(&["PhotoPane", name.as_str()]), Some(dir.as_path()));
        let shown = revealed_file(&found[0]);
        let _ = std::fs::remove_file(&file);
        assert_eq!(shown, Some(file));
        assert_eq!(revealed_file(&name), None);
    }

    #[test]
    fn a_path_with_steps_up_is_given_without_them_so_the_page_can_read_the_file() {
        use std::path::{Component, Path};
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<String>>();
        let dir = std::env::temp_dir().join(format!("photopane-up-{}", std::process::id()));
        let child = dir.join("child");
        std::fs::create_dir_all(&child).unwrap();
        let file = dir.join("photo.png");
        std::fs::write(&file, b"x").unwrap();
        let own = without_verbatim(std::fs::canonicalize(&file).unwrap());
        let whole_up = child.join("..").join("photo.png").to_string_lossy().into_owned();
        let got = files_in(args(&["PhotoPane", "../photo.png", "./../missing.png", whole_up.as_str(), "photo.png"]), Some(child.as_path()));
        let _ = std::fs::remove_file(&file);
        let _ = std::fs::remove_dir(&child);
        let _ = std::fs::remove_dir(&dir);
        // a file that is there: its own path as the system gives it (on Windows without \\?\), relative or whole
        assert_eq!(got[0], own.to_string_lossy());
        assert_eq!(got[2], own.to_string_lossy());
        assert!(!got[0].starts_with(r"\\?\"), "{got:?}");
        // one that is not: each `..` takes off the folder before it
        assert_eq!(got[1], dir.join("missing.png").to_string_lossy());
        for f in &got[..3] {
            assert!(Path::new(f).is_absolute(), "{f}");
            assert!(!Path::new(f).components().any(|c| c == Component::ParentDir), "{f}");
        }
        // (a path without them as before)
        assert_eq!(got[3], child.join("photo.png").to_string_lossy());
    }

    #[test]
    fn steps_up_are_taken_off_the_folder_before_them_never_past_the_root() {
        use std::path::Path;
        let plain = |p: &str| lexically_without_steps_up(Path::new(p));
        assert_eq!(plain("/a/b/../c"), Path::new("/a/c"));
        assert_eq!(plain("/a/./b/../../c/./d"), Path::new("/c/d"));
        assert_eq!(plain("/a/../../../c"), Path::new("/c"));
        assert_eq!(plain("../a/../../b"), Path::new("../../b"));
        assert_eq!(plain("a/.."), Path::new(""));
        // Windows' own form of a path as it is usually written; any other path as it is
        let written = |p: &str| without_verbatim(p.into()).to_string_lossy().into_owned();
        assert_eq!(written(r"\\?\C:\Photos\a.png"), r"C:\Photos\a.png");
        assert_eq!(written(r"\\?\UNC\server\share\a.png"), r"\\server\share\a.png");
        assert_eq!(written(r"\\?\Volume{0}\a.png"), r"\\?\Volume{0}\a.png");
        assert_eq!(written(r"C:\Photos\a.png"), r"C:\Photos\a.png");
        assert_eq!(written("/home/me/a.png"), "/home/me/a.png");
    }

    #[test]
    fn a_launcher_that_fails_at_once_is_an_error_one_still_running_is_not_waited_for() {
        let shell = |script: &str| {
            let mut c = if cfg!(windows) { std::process::Command::new("cmd") } else { std::process::Command::new("sh") };
            c.args(if cfg!(windows) { ["/C", script] } else { ["-c", script] });
            c
        };
        let wait = std::time::Duration::from_secs(10);
        assert_eq!(launched(shell("exit 0"), wait), Ok(()));
        assert!(launched(shell("exit 3"), wait).is_err());
        assert!(launched(std::process::Command::new("photopane-no-such-program"), wait).is_err());
        // (one that goes on: done when the time is up, not when it ends)
        let started = std::time::Instant::now();
        let slow = if cfg!(windows) { "ping -n 6 127.0.0.1 >NUL" } else { "sleep 5" };
        assert_eq!(launched(shell(slow), std::time::Duration::from_millis(200)), Ok(()));
        assert!(started.elapsed() < std::time::Duration::from_secs(4));
    }

    #[test]
    fn the_file_shown_is_one_argument_whatever_its_name() {
        use std::path::Path;
        // spaces, a comma, quotes, an ampersand, a name that starts like an option, Cyrillic: all in one argument
        let file = Path::new("/home/me/Мои фото, 2026/-R \"best\" & $HOME; rm.png");
        let (program, args) = reveal_command(file, true).unwrap();
        assert_eq!(program, "open");
        assert_eq!(args, [std::ffi::OsString::from("-R"), file.as_os_str().to_os_string()]);
        // Linux: the folder alone, the file's name not passed on
        let (program, args) = reveal_command(file, false).unwrap();
        assert_eq!(program, "xdg-open");
        assert_eq!(args, [Path::new("/home/me/Мои фото, 2026").as_os_str().to_os_string()]);
        // (a bare name has no folder to open)
        assert_eq!(reveal_command(Path::new("photo.png"), false), None);
        assert!(reveal_command(Path::new("photo.png"), true).is_some());
    }

    #[test]
    fn the_shell_gets_the_path_whole_with_backslashes_and_a_zero_at_the_end() {
        let wide = |s: &str| shell_path(s.encode_utf16());
        let expected = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let path = r"C:\Users\me\Мои фото, 2026\a b, c & d (1).png";
        assert_eq!(wide(path), expected(path));
        assert_eq!(wide("C:/Users/me/Мои фото/a.png"), expected(r"C:\Users\me\Мои фото\a.png"));
        assert_eq!(wide(""), [0]);
    }
}
