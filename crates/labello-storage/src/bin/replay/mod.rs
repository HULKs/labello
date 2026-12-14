//! Compile this executable against each release's own domain and storage crates.
use std::{
    collections::{BTreeMap, BTreeSet},
    error::Error,
    fs,
    io::Read,
    path::Path,
};

use labello_domain::{DatasetConfig, FocusWindow, ImageId, ImagesIndex, ScoringProjection};
use labello_storage::{DatasetRepository, paths};
use serde::{Deserialize, Serialize};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Capture {
    version: u32,
    dataset: String,
    images: BTreeMap<String, String>,
    workflows: BTreeMap<String, String>,
    versions: BTreeMap<String, String>,
    focus_digest: String,
    contributors: BTreeMap<String, String>,
}

fn digest(value: &impl Serialize) -> Result<String> {
    Ok(blake3::hash(&serde_json::to_vec(value)?)
        .to_hex()
        .to_string())
}

#[derive(Deserialize)]
struct History {
    version: u32,
    windows: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct SourceLog {
    length: u64,
}

#[derive(Deserialize)]
struct WorkCheckpoint {
    images: BTreeMap<ImageId, SourceLog>,
}

#[derive(Deserialize)]
struct Checkpoint {
    work: Option<WorkCheckpoint>,
}

fn historical_log_digest(path: &Path, source: Option<&SourceLog>) -> Result<String> {
    let mut hash = blake3::Hasher::new();
    match fs::File::open(path) {
        Ok(file) => {
            let length = file.metadata()?.len();
            let prefix = source.map_or(length, |s| s.length);
            if prefix > length {
                return Err("historical prefix missing".into());
            }
            hash.update_reader(file.take(prefix))?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && source.is_none() => {}
        Err(e) => return Err(e.into()),
    }
    Ok(hash.finalize().to_hex().to_string())
}

pub(super) async fn capture(root: &Path) -> Result<Capture> {
    let repo = DatasetRepository::new(root);
    // The online config and index readers can start a migration on v2.
    let config: DatasetConfig = toml::from_str(&fs::read_to_string(repo.dataset_path())?)?;
    if !matches!(config.schema_version, 3 | 4) || config.review_policy_version != 1 {
        eprintln!(
            "Finish schema and review-policy normalization with the deployed release before capturing replay."
        );
        return Err("unavailable normalized generation".into());
    }
    let index: ImagesIndex = match fs::File::open(repo.images_index_path()) {
        Ok(file) => serde_json::from_reader(file)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => ImagesIndex::default(),
        Err(e) => return Err(e.into()),
    };
    let indexed: BTreeSet<_> = index
        .images_by_hash
        .values()
        .map(|r| r.image_id.clone())
        .collect();
    let mut images = indexed.clone();
    // Detached membership was added after the old release. Read this optional
    // field independently so the same driver compiles against both versions.
    if repo.images_index_path().try_exists()? {
        let raw: serde_json::Value =
            serde_json::from_reader(fs::File::open(repo.images_index_path())?)?;
        if let Some(rows) = raw.get("detachedByHash") {
            for row in rows.as_object().ok_or("invalid detached index")?.values() {
                images.insert(serde_json::from_value(
                    row.get("imageId").ok_or("missing image id")?.clone(),
                )?);
            }
        }
    }
    let dir = root.join(paths::ANNOTATIONS_DIR);
    if dir.try_exists()? {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_symlink() {
                return Err("unexpected symbolic link".into());
            }
            if entry.file_type()?.is_dir() && entry.path().join(paths::EVENTS_FILE).try_exists()? {
                images.insert(ImageId::from(
                    entry
                        .file_name()
                        .into_string()
                        .map_err(|_| "invalid image id")?,
                ));
            }
        }
    }
    let mut out = Capture {
        version: 2,
        dataset: digest(&config.dataset_id)?,
        ..Default::default()
    };
    let checkpoint =
        match fs::File::open(root.join(".labello/migrations/schema-v3-to-v4/journal.json")) {
            Ok(file) => serde_json::from_reader::<_, Checkpoint>(file)?.work,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
    let mut scoring = ScoringProjection::default();
    for image in images {
        image.validate_path_segment()?;
        let events = repo.load_events(&image).await?;
        let mut state = labello_domain::rebuild_state(image.clone(), &events)?;
        state.bounding_box_visibility = Some(config.bounding_box_visibility);
        if indexed.contains(&image) {
            scoring.record_image(&state, &events);
        }
        out.images.insert(
            digest(&image)?,
            digest(&(
                historical_log_digest(
                    &repo.events_path(&image),
                    checkpoint.as_ref().and_then(|w| w.images.get(&image)),
                )?,
                indexed.contains(&image),
                &state.missing_object_evidence,
                &state.missing_object_submissions,
                &state.reviewer_corrections,
                &state.migration_dispositions,
                &state.migration_authors,
                &state.import_coverage,
                &state.task_states,
            ))?,
        );
        for task in &config.tasks {
            let reviews: Vec<_> = state.effective_reviews_for_task(&task.task_id).collect();
            out.workflows.insert(
                digest(&(&image, &task.task_id))?,
                digest(&(
                    reviews,
                    state.effective_review_outcome(task),
                    state.export_task_omission(task, &events),
                ))?,
            );
        }
        for (annotation, versions) in &state.annotations {
            for version in versions {
                out.versions.insert(
                    digest(&(&image, annotation, version.version))?,
                    digest(version)?,
                );
            }
        }
    }
    let mut focus = match fs::File::open(root.join(".labello/scoring/focus-v1.json")) {
        Ok(file) => {
            let history: History = serde_json::from_reader(file)?;
            if history.version != labello_domain::stats::scoring::SCORING_VERSION {
                return Err("unsupported focus history".into());
            }
            history.windows
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e.into()),
    };
    match fs::read(root.join(".labello/scoring/windows.jsonl")) {
        Ok(bytes) => {
            // A newline commits a window. Leave any interrupted tail untouched.
            let mut records = bytes.split(|byte| *byte == b'\n');
            records.next_back();
            for record in records {
                focus.push(serde_json::from_slice(record)?);
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    out.focus_digest = digest(&focus)?;
    // Hash the stored fields above. Different release readers can supply
    // different serialization defaults for the same legacy window.
    let focus: Vec<FocusWindow> = focus
        .into_iter()
        .map(serde_json::from_value)
        .collect::<std::result::Result<_, _>>()?;
    let mut scores = BTreeMap::new();
    scoring.finish(&mut scores, &focus);
    for (user, stats) in scores {
        out.contributors
            .insert(digest(&user)?, digest(&stats.history)?);
    }
    Ok(out)
}

pub(super) fn compare(before: Capture, after: Capture) -> Result<()> {
    if before.version != 2 || after.version != 2 || before.dataset != after.dataset {
        return Err("incompatible captures".into());
    }
    if before.focus_digest != after.focus_digest {
        return Err("scoring focus history mismatch".into());
    }
    let mut total = 0;
    for (label, a, b) in [
        ("images", before.images, after.images),
        ("workflows", before.workflows, after.workflows),
        ("object_versions", before.versions, after.versions),
        ("contributors", before.contributors, after.contributors),
    ] {
        let differences = a.iter().filter(|(k, v)| b.get(*k) != Some(*v)).count()
            + b.keys().filter(|k| !a.contains_key(*k)).count();
        total += differences;
        println!(
            "{label} baseline={} candidate={} mismatches={differences}",
            a.len(),
            b.len()
        );
    }
    if total != 0 {
        return Err("replay mismatch".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_counts_cannot_hide_a_changed_version_or_replaced_contributor() {
        let make = || Capture {
            version: 2,
            dataset: "dataset".into(),
            versions: [("version".into(), "original".into())].into(),
            contributors: [("first".into(), "credit".into())].into(),
            ..Default::default()
        };
        assert!(compare(make(), make()).is_ok());
        let mut corrupt = make();
        corrupt.versions.insert("version".into(), "changed".into());
        assert!(compare(make(), corrupt).is_err());
        let mut transferred = make();
        transferred.contributors = [("other".into(), "credit".into())].into();
        assert!(compare(make(), transferred).is_err());
    }
}
