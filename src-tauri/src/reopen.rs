//! Opens documents again after an update.
//!
//! An update closes every window, and each is a process of its own. So each
//! keeps a file that says what it shows, which Windows deletes when the process
//! ends in whatever way. Before the installer starts, these are gathered in one
//! list. The new version is started with `REOPEN`, takes one document from the
//! list, and starts itself again as long as there are more.

use std::{
    fs::File,
    io::{Seek, Write},
    marker::PhantomData,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{de::DeserializeOwned, Serialize};

/// The installer passes this on to the new version.
pub const REOPEN: &str = "--reopen";

pub struct OpenDocuments<T> {
    folder: Option<PathBuf>,
    own: Mutex<Option<File>>,
    kind: PhantomData<fn() -> T>,
}

/// Creates a file that is deleted when it is closed.
fn hold(path: &Path) -> std::io::Result<File> {
    let mut options = File::options();
    options.write(true).create(true).truncate(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, 0x0400_0000); // FILE_FLAG_DELETE_ON_CLOSE
    options.open(path)
}

/// After a power cut the files are still there. Those that are in use cannot be
/// opened by someone who does not allow that they are deleted.
fn left_behind(path: &Path) -> bool {
    #[cfg(windows)]
    {
        let mut options = File::options();
        options.read(true);
        std::os::windows::fs::OpenOptionsExt::share_mode(&mut options, 3); // Reading and writing
        options.open(path).is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

impl<T: Serialize + DeserializeOwned> OpenDocuments<T> {
    /// `folder` belongs to the app. Without one, nothing is kept.
    pub fn new(folder: Option<PathBuf>) -> Self {
        Self {
            folder,
            own: Mutex::new(None),
            kind: PhantomData,
        }
    }

    fn own_name() -> String {
        format!("{}.json", std::process::id())
    }

    /// Says what this window shows.
    pub fn set(&self, document: &T) -> std::io::Result<()> {
        let Some(folder) = self.folder.as_ref().map(|folder| folder.join("open")) else {
            return Ok(());
        };
        let mut own = self.own.lock().unwrap_or_else(|error| error.into_inner());
        if own.is_none() {
            std::fs::create_dir_all(&folder)?;
            *own = Some(hold(&folder.join(Self::own_name()))?);
        }
        if let Some(file) = own.as_mut() {
            file.set_len(0)?;
            file.rewind()?;
            file.write_all(&serde_json::to_vec(document)?)?;
        }
        Ok(())
    }

    /// What all windows show, or all but this one.
    pub fn list(&self, with_own: bool) -> Vec<T> {
        let folder = self.folder.as_ref().map(|folder| folder.join("open"));
        let files = folder.and_then(|folder| folder.read_dir().ok());
        files
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| with_own || entry.file_name() != *Self::own_name())
            .filter_map(|entry| {
                let path = entry.path();
                if left_behind(&path) {
                    let _ = std::fs::remove_file(path);
                    return None;
                }
                serde_json::from_slice(&std::fs::read(path).ok()?).ok()
            })
            .collect()
    }

    fn store(&self) -> Option<PathBuf> {
        Some(self.folder.as_ref()?.join("reopen.json"))
    }

    pub fn keep_for_update(&self) -> std::io::Result<()> {
        match self.store() {
            Some(store) => std::fs::write(store, serde_json::to_vec(&self.list(true))?),
            None => Ok(()),
        }
    }

    pub fn forget_update(&self) {
        if let Some(store) = self.store() {
            let _ = std::fs::remove_file(store);
        }
    }

    /// Takes the next document that can still be opened, and tells whether
    /// others are waiting.
    pub fn next_after_update(&self, usable: impl Fn(&T) -> bool) -> Option<(T, bool)> {
        let store = self.store()?;
        let text = std::fs::read(&store).ok()?;
        let mut waiting: Vec<T> = serde_json::from_slice(&text).unwrap_or_default();
        waiting.retain(usable);
        let next = waiting.pop();
        let more = !waiting.is_empty()
            && std::fs::write(&store, serde_json::to_vec(&waiting).ok()?).is_ok();
        if !more {
            self.forget_update();
        }
        next.map(|next| (next, more))
    }

    /// For the start of the app: what this window is to show, if it was started
    /// by an update.
    pub fn after_update(&self, usable: impl Fn(&T) -> bool) -> Option<T> {
        if !std::env::args_os().any(|arg| arg == REOPEN) {
            return None;
        }
        let (document, more) = self.next_after_update(usable)?;
        if more {
            if let Ok(program) = std::env::current_exe() {
                let _ = std::process::Command::new(program).arg(REOPEN).spawn();
            }
        }
        Some(document)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_documents_are_opened_once_after_an_update() {
        let folder = std::env::temp_dir().join(format!("reopen-{}", std::process::id()));
        let documents = || OpenDocuments::<String>::new(Some(folder.clone()));
        let window = documents();
        window.set(&"a longer first name".into()).unwrap();
        window.set(&"첫 문서".into()).unwrap();
        // Another window, one whose file is gone, and one that a power cut left.
        let write = |name: &str, text: &str| {
            let mut file = hold(&folder.join("open").join(name)).unwrap();
            file.write_all(&serde_json::to_vec(text).unwrap()).unwrap();
            file
        };
        let others = [write("other.json", "둘째"), write("gone.json", "gone")];
        #[cfg(windows)]
        std::fs::write(folder.join("open/left.json"), "\"left\"").unwrap();
        assert_eq!(window.list(true).len(), 3);
        assert_eq!(window.list(false).len(), 2);
        assert!(!folder.join("open/left.json").exists());
        window.keep_for_update().unwrap();
        #[cfg(windows)]
        {
            drop((window, others));
            assert!(documents().list(true).is_empty());
        }

        let next = || documents().next_after_update(|name| name != "gone");
        let (first, more) = next().unwrap();
        assert!(more);
        let (second, more) = next().unwrap();
        assert!(!more);
        let mut names = [first, second];
        names.sort();
        assert_eq!(names, ["둘째", "첫 문서"]);
        assert!(next().is_none());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
