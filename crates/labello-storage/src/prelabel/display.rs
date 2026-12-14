use super::*;
use crate::{StorageError, StorageResult};
#[cfg(target_os = "linux")]
use std::fs::File;

// Control is published by atomic replacement. Keeping its descriptor open
// prevents inode reuse while this generation projection is cached.
#[derive(Debug)]
pub(crate) struct DisplayControl {
    #[cfg(target_os = "linux")]
    file: File,
    #[cfg(target_os = "linux")]
    generations: Generations,
}

#[cfg(target_os = "linux")]
#[derive(Debug, Deserialize)]
struct Generations {
    version: u32,
    generation: u64,
    scopes: Vec<ScopeControl>,
}

impl DatasetRepository {
    pub(crate) async fn check_prediction_display(
        &self,
        dataset: &DatasetId,
        task: &TaskId,
        provenance: &PrelabelProvenance,
    ) -> StorageResult<()> {
        let unavailable =
            || StorageError::AssignmentConflict("prediction generation unavailable".into());
        dataset.validate_path_segment().map_err(|_| unavailable())?;
        let cache = self.prediction_display.clone();
        let root = self.root().parent().ok_or_else(unavailable)?.to_owned();
        let dataset = dataset.clone();
        let task = task.clone();
        let config = provenance.config_id.clone();
        let generation = tokio::task::spawn_blocking(move || {
            DisplayControl::current(&cache, &root, &dataset, &task, &config)
        })
        .await
        .ok()
        .flatten()
        .ok_or_else(unavailable)?;
        if generation.paused
            || generation.generation != provenance.generation
            || generation.scope_generation != provenance.scope_generation
        {
            return Err(StorageError::AssignmentConflict(
                "prediction was reset before display".into(),
            ));
        }
        Ok(())
    }
}

impl DisplayControl {
    #[cfg(target_os = "linux")]
    fn current(
        cache: &parking_lot::Mutex<Option<Self>>,
        root: &Path,
        dataset: &DatasetId,
        task: &TaskId,
        config: &PrelabelConfigId,
    ) -> Option<PrelabelGeneration> {
        use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
        use std::os::unix::fs::MetadataExt;
        let path = Path::new(".labello-server/prelabels")
            .join(dataset.as_str())
            .join("control.json");
        let file = File::from(
            openat2(
                File::open(root).ok()?,
                path,
                OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
                Mode::empty(),
                ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
            )
            .ok()?,
        );
        let meta = file.metadata().ok()?;
        if !meta.is_file() {
            return None;
        }
        let mut cache = cache.lock();
        if !cache
            .as_ref()
            .and_then(|c| c.file.metadata().ok())
            .is_some_and(|old| old.dev() == meta.dev() && old.ino() == meta.ino())
        {
            let generations: Generations =
                serde_json::from_reader(std::io::BufReader::new(&file)).ok()?;
            if generations.version != 1 {
                return None;
            }
            *cache = Some(Self { file, generations });
        }
        let generations = &cache.as_ref()?.generations;
        Some(PrelabelService::scope_generation(
            generations.generation,
            &generations.scopes,
            task,
            config,
        ))
    }

    #[cfg(not(target_os = "linux"))]
    fn current(
        _: &parking_lot::Mutex<Option<Self>>,
        _: &Path,
        _: &DatasetId,
        _: &TaskId,
        _: &PrelabelConfigId,
    ) -> Option<PrelabelGeneration> {
        None
    }
}
