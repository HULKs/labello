use std::path::Path;

use serde::{Serialize, de::DeserializeOwned};
use tokio::io::AsyncWriteExt;

use crate::error::{PathIo, PathJson, StorageError, StorageResult};

pub async fn read_json<T: DeserializeOwned>(path: &Path) -> StorageResult<T> {
    if !tokio::fs::try_exists(path).await.with_path(path)? {
        return Err(StorageError::NotFound(path.to_path_buf()));
    }
    let bytes = tokio::fs::read(path).await.with_path(path)?;
    serde_json::from_slice(&bytes).with_json_path(path)
}

pub async fn read_current_json<T: labello_domain::VersionedArtifact>(
    path: &Path,
) -> StorageResult<T> {
    if !tokio::fs::try_exists(path).await.with_path(path)? {
        return Err(StorageError::NotFound(path.to_path_buf()));
    }
    let bytes = tokio::fs::read(path).await.with_path(path)?;
    Ok(labello_domain::deserialize_current_artifact(&bytes)?)
}

pub async fn read_schema_version(path: &Path) -> StorageResult<u32> {
    if !tokio::fs::try_exists(path).await.with_path(path)? {
        return Err(StorageError::NotFound(path.to_path_buf()));
    }
    let bytes = tokio::fs::read(path).await.with_path(path)?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).with_json_path(path)?;
    value
        .get("schemaVersion")
        .and_then(serde_json::Value::as_u64)
        .and_then(|version| u32::try_from(version).ok())
        .ok_or_else(|| {
            labello_domain::DomainError::InvalidSchemaArtifact(
                "schemaVersion is missing or invalid".to_string(),
            )
            .into()
        })
}

pub async fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> StorageResult<()> {
    write_json_with_notice(path, value, None).await
}

pub(crate) type Notice = Option<(crate::changes::ChangeFeed, crate::changes::Change)>;

pub(crate) struct Publication {
    pub notice: Notice,
    pub progress: Option<crate::progress::Invalidation>,
}

impl From<Notice> for Publication {
    fn from(notice: Notice) -> Self {
        Self {
            notice,
            progress: None,
        }
    }
}

impl Publication {
    pub fn publish(self) {
        if let Some(progress) = self.progress {
            progress.publish();
        }
        if let Some((feed, change)) = self.notice {
            feed.publish(change);
        }
    }
}

pub(crate) async fn write_json_with_notice<T: Serialize>(
    path: &Path,
    value: &T,
    notice: impl Into<Publication>,
) -> StorageResult<()> {
    let staged = stage_json(path, value).await?;
    publish_file(staged, path, notice).await
}

pub(crate) async fn stage_json<T: Serialize>(
    path: &Path,
    value: &T,
) -> StorageResult<std::path::PathBuf> {
    let mut bytes = serde_json::to_vec_pretty(value).with_json_path(path)?;
    bytes.push(b'\n');
    stage_bytes(path, &bytes).await
}

pub async fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> StorageResult<()> {
    write_bytes_with_notice(path, bytes, None).await
}

pub(crate) async fn write_bytes_with_notice(
    path: &Path,
    bytes: &[u8],
    notice: impl Into<Publication>,
) -> StorageResult<()> {
    let staged = stage_bytes(path, bytes).await?;
    publish_file(staged, path, notice).await
}

/// Tokio can defer the final write error until flush. A successful fsync alone
/// can therefore leave a partial file ready for publication.
pub(crate) async fn flush_and_sync(file: &mut tokio::fs::File) -> std::io::Result<()> {
    file.flush().await?;
    file.sync_all().await
}

/// Prepare a synced sibling for atomic publication on the destination filesystem.
pub(crate) async fn stage_bytes(path: &Path, bytes: &[u8]) -> StorageResult<std::path::PathBuf> {
    if let Some(parent) = path.parent() {
        create_dir_all_synced(parent).await?;
    }
    let tmp_path = path.with_extension(format!("tmp-{}", uuid::Uuid::now_v7().simple()));
    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .with_path(&tmp_path)?;
    let result = async {
        file.write_all(bytes).await?;
        flush_and_sync(&mut file).await
    }
    .await;
    drop(file);
    if let Err(source) = result {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(StorageError::Io {
            path: tmp_path,
            source,
        });
    }
    Ok(tmp_path)
}

pub(crate) async fn publish_file(
    temporary: std::path::PathBuf,
    path: &Path,
    notice: impl Into<Publication>,
) -> StorageResult<()> {
    publish_file_with_sync(temporary, path, notice, sync_directory).await
}

pub(crate) fn sync_directory(path: &Path) -> StorageResult<()> {
    std::fs::File::open(path)
        .and_then(|dir| dir.sync_all())
        .with_path(path)
}

pub(crate) async fn publish_file_with_sync(
    temporary: std::path::PathBuf,
    path: &Path,
    notice: impl Into<Publication>,
    sync: fn(&Path) -> StorageResult<()>,
) -> StorageResult<()> {
    // Once rename starts, cancellation cannot separate visibility from notification.
    let notice = notice.into();
    let target = path.to_owned();
    tokio::task::spawn_blocking(move || {
        std::fs::rename(temporary, &target).with_path(&target)?;
        let result = target.parent().map_or(Ok(()), sync);
        // Even a failed directory sync can leave the new file visible.
        notice.publish();
        result
    })
    .await
    .map_err(|error| StorageError::Io {
        path: path.to_owned(),
        source: std::io::Error::other(error),
    })?
}

pub(crate) async fn remove_directory_with_notice(
    path: std::path::PathBuf,
    notice: Notice,
) -> StorageResult<()> {
    let target = path.clone();
    tokio::task::spawn_blocking(move || {
        let result = match std::fs::remove_dir_all(&target) {
            Ok(()) => target.parent().map_or(Ok(()), sync_directory),
            // A cancelled caller may retry after the first worker finished.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(source) => Err(StorageError::Io {
                path: target,
                source,
            }),
        };
        if let Some((feed, change)) = notice {
            feed.publish(change);
        }
        result
    })
    .await
    .map_err(|error| StorageError::Io {
        path,
        source: std::io::Error::other(error),
    })?
}

pub async fn create_dir_all_synced(path: &Path) -> StorageResult<()> {
    if tokio::fs::try_exists(path).await.with_path(path)? {
        return Ok(());
    }
    let mut missing = Vec::new();
    let mut cursor = path;
    while !tokio::fs::try_exists(cursor).await.with_path(cursor)? {
        missing.push(cursor.to_path_buf());
        cursor = cursor.parent().ok_or_else(|| StorageError::Io {
            path: path.to_path_buf(),
            source: std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "directory has no existing parent",
            ),
        })?;
    }
    tokio::fs::create_dir_all(path).await.with_path(path)?;
    for directory in missing.iter().rev() {
        sync_parent(directory).await?;
    }
    Ok(())
}

pub async fn sync_parent(path: &Path) -> StorageResult<()> {
    if let Some(parent) = path.parent() {
        tokio::fs::File::open(parent)
            .await
            .with_path(parent)?
            .sync_all()
            .await
            .with_path(parent)?;
    }
    Ok(())
}
