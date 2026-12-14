use std::{fs::File, path::Path};

pub const DATASET_FILE: &str = "labello.dataset.toml";
pub const SCHEMA_FILE: &str = "labello.schema.json";
pub const IMAGES_INDEX_FILE: &str = "images-index.json";
pub const IMAGES_DIR: &str = "images";
pub const ANNOTATIONS_DIR: &str = "annotations";
pub const STATE_FILE: &str = "state.json";
pub const EVENTS_FILE: &str = "events.jsonl";
pub const USERS_DIR: &str = "users";
pub const KEYBINDINGS_FILE: &str = "keybindings.toml";
pub const SNAPSHOTS_DIR: &str = ".labello/snapshots";
pub const SNAPSHOT_MANIFEST_FILE: &str = "manifest.json";
pub const IMPORTS_DIR: &str = ".labello/imports";
pub const IMPORT_MANIFEST_FILE: &str = "manifest.json";
pub const IMPORT_SOURCE_OBJECTS_FILE: &str = "source-objects.jsonl";
pub const ARTIFACT_MIGRATION_DIR: &str = ".labello/migrations/schema-v2-to-v3";
pub const ARTIFACT_MIGRATION_JOURNAL_FILE: &str = "journal.json";
pub const ARTIFACT_MIGRATION_GENERATIONS_DIR: &str = "generations";

pub(crate) fn open_regular(root: &Path, relative: &Path) -> std::io::Result<File> {
    use std::path::Component;
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(std::io::Error::other("invalid member"));
    }
    #[cfg(target_os = "linux")]
    let file = {
        use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
        let directory = File::open(root)?;
        let fd = openat2(
            &directory,
            relative,
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
            Mode::empty(),
            ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
        )?;
        File::from(fd)
    };
    #[cfg(not(target_os = "linux"))]
    let file = {
        let mut path = root.to_path_buf();
        for part in relative.components() {
            path.push(part);
            if std::fs::symlink_metadata(&path)?.file_type().is_symlink() {
                return Err(std::io::Error::other("invalid member"));
            }
        }
        File::open(path)?
    };
    if !file.metadata()?.is_file() {
        return Err(std::io::Error::other("invalid member"));
    }
    Ok(file)
}
