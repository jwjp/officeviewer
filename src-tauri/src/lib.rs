use std::{
    fs::File,
    io::{Seek, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::Serialize;
use tauri::{ipc::Response, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const MAX_FILE_BYTES: u64 = 200 * 1024 * 1024;
const MAX_RECENT: usize = 8;
/// The installer passes this on to the new version.
const REOPEN: &str = "--reopen";
const EXTENSIONS: &[&str] = &[
    "pdf", "hwp", "hwpx", "docx", "docm", "dotx", "pptx", "pptm", "ppsx", "potx", "odt", "ott",
    "rtf", "odp", "otp", "epub",
];

/// Files the user has chosen in this session. The page only ever sees the
/// index, so it cannot ask for any other path.
struct Allowed(Mutex<Vec<PathBuf>>);
struct Startup(Mutex<Option<usize>>);
struct RecentStore(Option<PathBuf>);
struct OpenDocuments(Option<PathBuf>, Mutex<Option<File>>);
struct ReadyUpdate(Mutex<Option<(Update, Vec<u8>)>>);

#[derive(Serialize)]
struct Document {
    id: usize,
    name: String,
    folder: String,
}

fn supported_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            EXTENSIONS
                .iter()
                .any(|item| extension.eq_ignore_ascii_case(item))
        })
}

fn allowed_link(url: &str) -> bool {
    if url.len() > 2048 || url.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return false;
    }
    ["https://", "http://", "mailto:"].iter().any(|scheme| {
        url.strip_prefix(scheme)
            .is_some_and(|rest| !rest.is_empty())
    })
}

impl Allowed {
    fn add(&self, path: PathBuf) -> usize {
        let mut paths = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(id) = paths.iter().position(|item| item == &path) {
            return id;
        }
        paths.push(path);
        paths.len() - 1
    }

    fn get(&self, id: usize) -> Option<PathBuf> {
        let paths = self.0.lock().unwrap_or_else(|error| error.into_inner());
        paths.get(id).cloned()
    }

    fn describe(&self, path: &Path) -> Document {
        let text = |part: Option<&std::ffi::OsStr>| {
            part.map(|item| item.to_string_lossy().into_owned())
                .unwrap_or_default()
        };
        Document {
            id: self.add(path.to_path_buf()),
            name: text(path.file_name()),
            folder: text(path.parent().map(Path::as_os_str)),
        }
    }
}

fn load_recent(store: &Path) -> Vec<PathBuf> {
    std::fs::read_to_string(store)
        .ok()
        .and_then(|text| serde_json::from_str::<Vec<PathBuf>>(&text).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|path| supported_file(path))
        .take(MAX_RECENT)
        .collect()
}

/// Every document has a process of its own, and opening several at once makes
/// them all write here. They take turns, and readers never see half a file.
fn remember(store: &Path, path: &Path) -> std::io::Result<()> {
    if let Some(folder) = store.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let turn = std::fs::File::create(store.with_extension("lock"))?;
    turn.lock()?;
    let mut paths = load_recent(store);
    paths.retain(|item| item != path);
    paths.insert(0, path.to_path_buf());
    paths.truncate(MAX_RECENT);
    let draft = store.with_extension("new");
    std::fs::write(&draft, serde_json::to_string_pretty(&paths)?)?;
    std::fs::rename(draft, store)
}

/// An update closes every window, and each is a process of its own. So each
/// keeps a file that names its document, which Windows deletes when the
/// process ends in whatever way.
impl OpenDocuments {
    fn set(&self, path: &Path) -> std::io::Result<()> {
        let Some(folder) = &self.0 else {
            return Ok(());
        };
        let mut slot = self.1.lock().unwrap_or_else(|error| error.into_inner());
        if slot.is_none() {
            std::fs::create_dir_all(folder)?;
            let mut options = File::options();
            options.write(true).create(true).truncate(true);
            #[cfg(windows)]
            std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, 0x0400_0000); // FILE_FLAG_DELETE_ON_CLOSE
            *slot = Some(options.open(folder.join(format!("{}.json", std::process::id())))?);
        }
        if let Some(file) = slot.as_mut() {
            file.set_len(0)?;
            file.rewind()?;
            file.write_all(&serde_json::to_vec(path)?)?;
        }
        Ok(())
    }

    fn list(&self) -> Vec<PathBuf> {
        let read = |path: PathBuf| serde_json::from_slice(&std::fs::read(path).ok()?).ok();
        let files = self.0.as_ref().and_then(|folder| folder.read_dir().ok());
        files
            .into_iter()
            .flatten()
            .filter_map(|entry| read(entry.ok()?.path()))
            .collect()
    }

    fn reopen_list(&self) -> Option<PathBuf> {
        Some(self.0.as_ref()?.with_file_name("reopen.json"))
    }

    fn keep_for_update(&self) -> std::io::Result<()> {
        match self.reopen_list() {
            Some(store) => std::fs::write(store, serde_json::to_vec(&self.list())?),
            None => Ok(()),
        }
    }

    /// What was open before the update. It is asked for once.
    fn take_after_update(&self) -> Vec<PathBuf> {
        let Some(store) = self.reopen_list() else {
            return Vec::new();
        };
        let paths = std::fs::read(&store)
            .ok()
            .and_then(|text| serde_json::from_slice::<Vec<PathBuf>>(&text).ok())
            .unwrap_or_default();
        let _ = std::fs::remove_file(store);
        paths.into_iter().filter(|path| path.is_file()).collect()
    }
}

/// The page has its own words for "missing" and "tooLarge".
fn read_limited(path: &Path) -> Result<Vec<u8>, String> {
    let explain = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::NotFound => "missing".into(),
        _ => error.to_string(),
    };
    if std::fs::metadata(path).map_err(explain)?.len() > MAX_FILE_BYTES {
        return Err("tooLarge".into());
    }
    std::fs::read(path).map_err(explain)
}

#[tauri::command]
fn startup_document(startup: State<'_, Startup>, allowed: State<'_, Allowed>) -> Option<Document> {
    let id = *startup.0.lock().unwrap_or_else(|error| error.into_inner());
    let path = allowed.get(id?)?;
    Some(allowed.describe(&path))
}

#[tauri::command(async)]
fn pick_document(allowed: State<'_, Allowed>) -> Result<Option<Document>, String> {
    let Some(path) = rfd::FileDialog::new()
        .add_filter(
            "PDF, HWP, HWPX, DOCX, ODT, RTF, PPTX, ODP, EPUB",
            EXTENSIONS,
        )
        .pick_file()
    else {
        return Ok(None);
    };
    if !supported_file(&path) {
        return Err("Supported files: PDF, HWP, HWPX, DOCX, ODT, RTF, PPTX, ODP and EPUB".into());
    }
    Ok(Some(allowed.describe(&path)))
}

#[tauri::command(async)]
fn read_document(
    id: usize,
    allowed: State<'_, Allowed>,
    recent: State<'_, RecentStore>,
    open: State<'_, OpenDocuments>,
) -> Result<Response, String> {
    let path = allowed.get(id).ok_or("That file was not chosen")?;
    let _ = open.set(&path);
    let bytes = read_limited(&path)?;
    if let Some(store) = recent.0.as_ref() {
        // Losing the recent list is not a reason to refuse the document.
        let _ = remember(store, &path);
    }
    Ok(Response::new(bytes))
}

#[tauri::command]
fn recent_documents(recent: State<'_, RecentStore>, allowed: State<'_, Allowed>) -> Vec<Document> {
    recent
        .0
        .as_ref()
        .map(|store| load_recent(store))
        .unwrap_or_default()
        .iter()
        .map(|path| allowed.describe(path))
        .collect()
}

#[tauri::command]
fn clear_recent(recent: State<'_, RecentStore>) -> Result<(), String> {
    match recent.0.as_ref().map(std::fs::remove_file) {
        Some(Err(error)) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !allowed_link(&url) {
        return Err("Only web and email links can be opened".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("Opening links is only available in the Windows app".into())
}

/// Downloads a newer version, if there is one. The updater checks its
/// signature before the bytes are returned.
#[tauri::command]
async fn prepare_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let updater = app
        .updater_builder()
        .installer_arg(REOPEN)
        .build()
        .map_err(|error| error.to_string())?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        return Ok(None);
    };
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|error| error.to_string())?;
    let version = update.version.clone();
    let ready = app.state::<ReadyUpdate>();
    *ready.0.lock().map_err(|error| error.to_string())? = Some((update, bytes));
    Ok(Some(version))
}

#[tauri::command]
fn install_update(
    ready: State<'_, ReadyUpdate>,
    open: State<'_, OpenDocuments>,
) -> Result<(), String> {
    let ready = ready.0.lock().map_err(|error| error.to_string())?;
    let (update, bytes) = ready.as_ref().ok_or("No update has been downloaded")?;
    // Not being able to open the documents again is no reason to refuse the update.
    let _ = open.keep_for_update();
    // This only returns when the installer could not be started.
    update.install(bytes).map_err(|error| {
        open.take_after_update();
        error.to_string()
    })
}

/// Opens what was open before the update: one document here, the others in
/// windows of their own.
fn reopen(app: &tauri::App) {
    let paths = app.state::<OpenDocuments>().take_after_update();
    let Some((first, others)) = paths.split_first() else {
        return;
    };
    let id = app.state::<Allowed>().add(first.clone());
    let startup = app.state::<Startup>();
    *startup.0.lock().unwrap_or_else(|error| error.into_inner()) = Some(id);
    if let Ok(program) = std::env::current_exe() {
        for path in others {
            let _ = std::process::Command::new(&program).arg(path).spawn();
        }
    }
}

/// A page sees what is in a dropped file but not where it is, so it hands the
/// file to WebView2, which knows. The page cannot make up a file with a path.
#[cfg(windows)]
fn listen_for_drops(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webview2_com::{
        take_pwstr, Microsoft::Web::WebView2::Win32::*, WebMessageReceivedEventHandler,
    };
    use windows_core::{Interface, PWSTR};

    let page = window.clone();
    let dropped = move |args: Option<ICoreWebView2WebMessageReceivedEventArgs>| unsafe {
        let Some(args) = args else { return Ok(()) };
        let args: ICoreWebView2WebMessageReceivedEventArgs2 = args.cast()?;
        // Other messages come without objects.
        let Ok(objects) = args.AdditionalObjects() else {
            return Ok(());
        };
        let file: ICoreWebView2File = objects.GetValueAtIndex(0)?.cast()?;
        let mut path = PWSTR::null();
        file.Path(&mut path)?;
        let path = PathBuf::from(take_pwstr(path));
        // Files out of an archive or a mail have no path.
        let document = path
            .is_absolute()
            .then(|| page.state::<Allowed>().describe(&path));
        let detail = serde_json::to_string(&document).unwrap_or_else(|_| "null".into());
        let _ = page.eval(format!(
            "dispatchEvent(new CustomEvent('shelldrop', {{ detail: {detail} }}))"
        ));
        Ok(())
    };
    window.with_webview(move |webview| unsafe {
        let handler =
            WebMessageReceivedEventHandler::create(Box::new(move |_, args| dropped(args)));
        if let Ok(webview) = webview.controller().CoreWebView2() {
            let _ = webview.add_WebMessageReceived(&handler, &mut 0);
        }
    })
}

pub fn run() {
    let allowed = Allowed(Mutex::new(Vec::new()));
    let startup = std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|path| supported_file(path))
        .map(|path| allowed.add(std::path::absolute(&path).unwrap_or(path)));

    tauri::Builder::default()
        .manage(allowed)
        .manage(Startup(Mutex::new(startup)))
        .manage(ReadyUpdate(Mutex::new(None)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let store = app.path().app_config_dir().ok();
            app.manage(OpenDocuments(
                store.as_ref().map(|folder| folder.join("open")),
                Mutex::new(None),
            ));
            app.manage(RecentStore(store.map(|folder| folder.join("recent.json"))));
            if std::env::args_os().any(|arg| arg == REOPEN) {
                reopen(app);
            }
            #[cfg(windows)]
            for window in app.webview_windows().values() {
                listen_for_drops(window)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            startup_document,
            pick_document,
            read_document,
            recent_documents,
            clear_recent,
            open_link,
            prepare_update,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Officeview");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_document_extensions_are_supported() {
        for name in [
            "a.pdf",
            "공문.HWP",
            "C:\\data\\b.v2.HwpX",
            "c.docx",
            "d.pptx",
        ] {
            assert!(supported_file(Path::new(name)), "{name}");
        }
        for name in ["a.exe", "pdf", "a.pdf.lnk", "a.doc", "a.", ""] {
            assert!(!supported_file(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn only_web_and_email_links_reach_the_system() {
        for url in [
            "https://example.com/a?b=1",
            "http://example.com",
            "mailto:a@example.com",
        ] {
            assert!(allowed_link(url), "{url}");
        }
        for url in [
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\System32\\calc.exe",
            "javascript:alert(1)",
            "ms-settings:",
            "\\\\server\\share",
            "https://",
            "https://example.com/ extra",
            "https://example.com/\r\nnext",
            "",
        ] {
            assert!(!allowed_link(url), "{url}");
        }
        assert!(!allowed_link(&format!("https://{}", "a".repeat(2048))));
    }

    #[test]
    fn a_path_keeps_one_id_and_unknown_ids_are_refused() {
        let allowed = Allowed(Mutex::new(Vec::new()));
        let first = allowed.add(PathBuf::from("a.pdf"));
        let second = allowed.add(PathBuf::from("b.pdf"));
        assert_ne!(first, second);
        assert_eq!(allowed.add(PathBuf::from("a.pdf")), first);
        assert_eq!(allowed.get(second), Some(PathBuf::from("b.pdf")));
        assert_eq!(allowed.get(2), None);
    }

    #[test]
    fn missing_and_large_files_have_their_own_answers() {
        let path =
            std::env::temp_dir().join(format!("officeview-large-{}.pdf", std::process::id()));
        assert_eq!(read_limited(&path), Err("missing".into()));
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(MAX_FILE_BYTES + 1).unwrap();
        assert_eq!(read_limited(&path), Err("tooLarge".into()));
        file.set_len(3).unwrap();
        assert_eq!(read_limited(&path), Ok(vec![0; 3]));
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn open_documents_are_opened_once_after_an_update() {
        let folder = std::env::temp_dir().join(format!("officeview-open-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let [first, second] = ["첫 문서.pdf", "b.pdf"].map(|name| folder.join(name));
        std::fs::write(&second, "x").unwrap();
        let open = || OpenDocuments(Some(folder.join("open")), Mutex::new(None));
        let window = open();
        window.set(&first).unwrap();
        assert_eq!(open().list(), vec![first.clone()]);
        window.set(&second).unwrap();
        // Another window, whose file is gone by the time of the update.
        std::fs::write(
            folder.join("open/other.json"),
            serde_json::to_vec(&first).unwrap(),
        )
        .unwrap();
        assert_eq!(open().list().len(), 2);
        window.keep_for_update().unwrap();
        #[cfg(windows)]
        {
            drop(window);
            assert_eq!(open().list(), vec![first]);
        }
        assert_eq!(open().take_after_update(), vec![second]);
        assert!(open().take_after_update().is_empty());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn the_recent_list_is_ordered_unique_and_bounded() {
        let folder = std::env::temp_dir().join(format!("officeview-recent-{}", std::process::id()));
        let store = folder.join("recent.json");
        for index in 0..MAX_RECENT + 3 {
            remember(&store, Path::new(&format!("{index}.pdf"))).unwrap();
        }
        remember(&store, Path::new("5.pdf")).unwrap();
        let paths = load_recent(&store);
        assert_eq!(paths.len(), MAX_RECENT);
        assert_eq!(paths[0], PathBuf::from("5.pdf"));
        assert_eq!(
            paths.iter().filter(|path| path.ends_with("5.pdf")).count(),
            1
        );
        std::fs::write(&store, "[\"a.exe\", \"b.hwp\"]").unwrap();
        assert_eq!(load_recent(&store), vec![PathBuf::from("b.hwp")]);
        std::fs::write(&store, "broken").unwrap();
        assert!(load_recent(&store).is_empty());
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn documents_opened_together_all_reach_the_recent_list() {
        let folder = std::env::temp_dir().join(format!("officeview-turns-{}", std::process::id()));
        let store = folder.join("recent.json");
        for _ in 0..20 {
            std::thread::scope(|scope| {
                for index in 0..MAX_RECENT {
                    let store = &store;
                    scope.spawn(move || {
                        remember(store, Path::new(&format!("{index}.pdf"))).unwrap();
                    });
                }
            });
            assert_eq!(load_recent(&store).len(), MAX_RECENT);
            std::fs::remove_file(&store).unwrap();
        }
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
