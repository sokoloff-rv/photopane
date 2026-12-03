// Hide the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Emitter, Manager};
use tauri_plugin_window_state::StateFlags;

/// File paths in a command line (a double-clicked .psd, "Open with"), without the program and flags.
fn files_in(args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter().skip(1).filter(|a| !a.starts_with('-')).collect()
}

/// The files PhotoPane was started with; the page asks once it is ready.
#[tauri::command]
fn startup_files() -> Vec<String> {
    files_in(std::env::args())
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

/// Windows: Explorer takes changed file associations and their icons at once, not after a restart.
#[cfg(windows)]
fn associations_changed() {
    const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0;
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) };
}

/// An address of the project's page in the system's browser.
fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    let r = std::process::Command::new("explorer").arg(url).spawn();
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(url).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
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

/// Windows: tells Explorer that file associations changed (associate_psd).
#[cfg(windows)]
#[link(name = "shell32")]
extern "system" {
    fn SHChangeNotify(event_id: i32, flags: u32, item1: *const std::ffi::c_void, item2: *const std::ffi::c_void);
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

/// Help → About: the source code page in the system's browser (this one address only; the page asks no other).
#[tauri::command]
fn open_source_page() -> Result<(), String> {
    open_in_browser("https://github.com/sokoloff-rv/photopane")
}

/// The update window's «What's new»: the release page of a version (letters, digits, dots and hyphens only, as in
/// 0.9.0-beta.1) in the system's browser.
#[tauri::command]
fn open_release_page(version: String) -> Result<(), String> {
    if version.is_empty() || !version.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return Err("bad version".into());
    }
    open_in_browser(&format!("https://github.com/sokoloff-rv/photopane/releases/tag/v{version}"))
}

/// Help → Report a Problem: the site's report page in the system's browser, with the query the page made (the
/// version, the system, the language: letters, digits and . - _ = & only, so the address stays this page).
#[tauri::command]
fn open_report_page(query: String) -> Result<(), String> {
    let allowed = |c: char| c.is_ascii_alphanumeric() || ".-_=&".contains(c);
    if query.is_empty() || query.len() > 200 || !query.chars().all(allowed) {
        return Err("bad query".into());
    }
    open_in_browser(&format!("https://photopane.net/report?{query}"))
}

fn main() {
    let mut context = tauri::generate_context!();
    // The portable version: the app's folders (config, data and local data, its cache and logs below) are "PhotoPane
    // Data", and what resolves through them follows: the web view's storage (settings, downloaded AI models, fonts;
    // the web view's data folder is the local data one on Windows), the window's place (the window-state plugin).
    if let Some(dir) = portable_dir() {
        context.config_mut().app.app_directories_override =
            Some(tauri::utils::config::AppDirectoriesOverride::Root(dir.clone()));
    }
    tauri::Builder::default()
        // a second launch (a file opened from Explorer while PhotoPane runs) brings this window forward and
        // opens the file here
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let files = files_in(args);
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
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
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![startup_files, is_portable, associate_psd, show_window, open_source_page, open_release_page, open_report_page])
        .build(context)
        .expect("error while building PhotoPane")
        .run(|_app, _event| {
            // macOS: files opened from Finder arrive as an event
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                let files: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                if !files.is_empty() {
                    let _ = _app.emit("open-files", files);
                }
            }
        });
}
