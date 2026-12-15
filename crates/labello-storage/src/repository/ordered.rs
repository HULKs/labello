use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures::future::try_join_all;
use labello_contract::{DecimalU64, inspection::*};
use labello_domain::{TaskStatus, Timestamp};
use std::ops::Bound::{Excluded, Unbounded};

#[derive(Default, Debug)]
struct Dirty {
    revision: u64,
    rebuild: bool,
    initialized: bool,
    // Preserve edits arriving during a rebuild without repeatedly restarting
    // the entire scan. A catalog/config publication still supersedes it.
    catalog_revision: u64,
    primed: BTreeMap<ImageId, Summary>,
    images: BTreeSet<ImageId>,
}

#[derive(Default, Debug)]
pub(super) struct Cache {
    dirty: Mutex<Dirty>,
    index: AsyncMutex<Index>,
}

impl Cache {
    pub(super) fn invalidate(&self, image: Option<&ImageId>) {
        let mut dirty = self.dirty.lock();
        dirty.revision += 1;
        if let Some(id) = image {
            dirty.primed.remove(id);
            dirty.images.insert(id.clone());
        } else {
            dirty.catalog_revision += 1;
            dirty.primed.clear();
            dirty.rebuild = true;
            dirty.images.clear();
        }
    }
}

#[derive(Default, Debug)]
struct Summary {
    statuses: BTreeMap<String, String>,
    classes: BTreeSet<(String, String)>,
    // Keep repeated actions compact while preserving event-level conjunctions
    // of actor, action and time filters.
    events: BTreeMap<(String, String), Vec<Timestamp>>,
}

#[derive(Debug)]
struct Entry {
    aspect_ratio: f32,
    hash: String,
    keys: [String; 3],
    searchable: Vec<String>,
    summary: Summary,
}

type Key = (String, ImageId);

#[derive(Default, Debug)]
struct Index {
    generation: String,
    entries: BTreeMap<ImageId, Entry>,
    ordered: [BTreeSet<Key>; 3],
    counts: BTreeMap<String, usize>,
    // Every 50th match, in query order. No paths or labels in the seek token.
    anchors: BTreeMap<String, Vec<ImageId>>,
    // Only the most recent grid directory. Never retain privileged tile data.
    grid: Option<InspectionNavigator>,
    images: Option<Arc<ImagesIndex>>,
    tasks: Vec<String>,
}

fn status_name(status: &TaskStatus) -> &'static str {
    match status {
        TaskStatus::Pending => "pending",
        TaskStatus::InProgress => "in_progress",
        TaskStatus::Submitted => "submitted",
        TaskStatus::Completed => "completed",
        TaskStatus::NeedsCorrection => "needs_correction",
        TaskStatus::LegacyAdjudicationRequired => "adjudication_required",
    }
}

impl Entry {
    fn new(image: &ImageRecord, summary: Summary, tasks: &[String]) -> Self {
        let path = image.canonical_path.to_lowercase();
        let last = summary
            .events
            .values()
            .flatten()
            .max()
            .map(|at| at.format("%Y-%m-%dT%H:%M:%S%.9fZ").to_string())
            .unwrap_or_default();
        let status = tasks
            .iter()
            .map(|task| summary.statuses.get(task).map_or("pending", String::as_str))
            .min()
            .unwrap_or("");
        Self {
            aspect_ratio: image.width as f32 / image.height.max(1) as f32,
            keys: [path.clone(), last, status.to_owned()],
            hash: image.blake3.clone(),
            searchable: [
                image.image_id.to_string().to_lowercase(),
                image.blake3.to_lowercase(),
                image.file_name.to_lowercase(),
                path,
            ]
            .into_iter()
            .chain(
                image
                    .known_paths
                    .iter()
                    .chain(&image.duplicate_paths)
                    .map(|s| s.to_lowercase()),
            )
            .collect(),
            summary,
        }
    }

    fn matches(
        &self,
        query: &InspectionQuery,
        tasks: &[String],
        from: Option<Timestamp>,
        until: Option<Timestamp>,
    ) -> bool {
        let status = |task: &String| {
            self.summary
                .statuses
                .get(task)
                .map_or("pending", String::as_str)
        };
        if !query.search.is_empty() && !self.searchable.iter().any(|s| s.contains(&query.search)) {
            return false;
        }
        if let Some(task) = &query.workflow {
            if !tasks.contains(task) || query.status.as_ref().is_some_and(|s| status(task) != s) {
                return false;
            }
        } else if let Some(wanted) = &query.status {
            let ok = if wanted == "completed" {
                !tasks.is_empty() && tasks.iter().all(|t| status(t) == wanted)
            } else {
                tasks.iter().any(|t| status(t) == wanted)
            };
            if !ok {
                return false;
            }
        }
        if let Some(class) = &query.class
            && !self
                .summary
                .classes
                .iter()
                .any(|(t, c)| c == class && query.workflow.as_ref().is_none_or(|w| w == t))
        {
            return false;
        }
        (query.actor.is_none() && query.action.is_none() && from.is_none() && until.is_none())
            || self.summary.events.iter().any(|((actor, action), times)| {
                query.actor.as_ref().is_none_or(|s| s == actor)
                    && query.action.as_ref().is_none_or(|s| s == action)
                    && times.iter().any(|at| {
                        from.is_none_or(|start| *at >= start) && until.is_none_or(|end| *at < end)
                    })
            })
    }
}

impl Index {
    fn replace(&mut self, id: &ImageId, entry: Entry) {
        if let Some(old) = self.entries.remove(id) {
            for (order, key) in self.ordered.iter_mut().zip(old.keys) {
                order.remove(&(key, id.clone()));
            }
        }
        for (order, key) in self.ordered.iter_mut().zip(&entry.keys) {
            order.insert((key.clone(), id.clone()));
        }
        self.entries.insert(id.clone(), entry);
    }
}

impl Summary {
    fn from_history(state: &ImageState, events: &[EventLogEntry]) -> Self {
        let mut history = BTreeMap::<_, Vec<_>>::new();
        for event in events {
            history
                .entry((
                    event.actor_user_id.to_string(),
                    super::timeline::action(event),
                ))
                .or_default()
                .push(event.timestamp);
        }
        Self {
            statuses: state
                .task_states
                .iter()
                .map(|(id, s)| (id.to_string(), status_name(&s.status).into()))
                .collect(),
            classes: state
                .active_annotations()
                .map(|a| (a.task_id.to_string(), a.class_id.to_string()))
                .collect(),
            events: history,
        }
    }
}

impl DatasetRepository {
    /// Called only under the image lock. Stage compact history facts while
    /// another reader already has the replay in hand. The index takes ownership.
    pub(crate) fn prime_inspection(&self, state: &ImageState, events: &[EventLogEntry]) {
        if events.is_empty() {
            return;
        }
        let id = &state.image_id;
        let needed =
            |dirty: &Dirty| !dirty.initialized || dirty.rebuild || dirty.images.contains(id);
        {
            let dirty = self.ordered.dirty.lock();
            if !needed(&dirty) || dirty.primed.contains_key(id) {
                return;
            }
        }
        // Other images can keep priming while this history is summarized.
        let summary = Summary::from_history(state, events);
        let mut dirty = self.ordered.dirty.lock();
        if needed(&dirty) {
            dirty.primed.insert(id.clone(), summary);
        }
    }

    async fn inspection_summary(&self, id: &ImageId) -> StorageResult<Summary> {
        let lock = self.image_lock(id);
        let _guard = lock.lock().await;
        if let Some(summary) = self.ordered.dirty.lock().primed.remove(id) {
            return Ok(summary);
        }
        let (state, events) = self.load_image_state_with_events(id).await?;
        Ok(Summary::from_history(&state, &events))
    }

    async fn refresh_order(
        &self,
        index: &mut Index,
        metadata: &DatasetMetadata,
    ) -> StorageResult<()> {
        loop {
            let (revision, catalog_revision, rebuild, changed) = {
                let dirty = self.ordered.dirty.lock();
                if index.images.is_some() && !dirty.rebuild && dirty.images.is_empty() {
                    return Ok(());
                }
                (
                    dirty.revision,
                    dirty.catalog_revision,
                    dirty.rebuild || index.images.is_none(),
                    dirty.images.clone(),
                )
            };
            if rebuild {
                let images = self.load_images_index_shared().await?;
                let mut next = Index {
                    tasks: metadata
                        .tasks
                        .iter()
                        .map(|t| t.task_id.to_string())
                        .collect(),
                    ..Default::default()
                };
                let directory = self.root.join(paths::ANNOTATIONS_DIR);
                let mut dirs = tokio::fs::read_dir(&directory)
                    .await
                    .with_path(&directory)?;
                let mut histories = BTreeSet::new();
                while let Some(entry) = dirs.next_entry().await.with_path(&directory)? {
                    if let Some(name) = entry.file_name().to_str() {
                        histories.insert(name.to_owned());
                    }
                }
                // Overlap independent history reads without spawning tasks that
                // outlive a cancelled request or holding the entire corpus in RAM.
                let mut records = images.images_by_hash.values();
                loop {
                    let batch: Vec<_> = records.by_ref().take(8).collect();
                    if batch.is_empty() {
                        break;
                    }
                    let reads = batch.iter().map(|image| async {
                        if histories.contains(image.image_id.as_str()) {
                            self.inspection_summary(&image.image_id).await
                        } else {
                            Ok(Summary::default())
                        }
                    });
                    for (image, summary) in batch.iter().zip(try_join_all(reads).await?) {
                        next.replace(&image.image_id, Entry::new(image, summary, &next.tasks));
                    }
                }
                next.images = Some(images);
                *index = next;
            } else {
                for id in changed {
                    if let Some(old) = index.entries.get(&id) {
                        let image = &index.images.as_ref().unwrap().images_by_hash[&old.hash];
                        let summary = self.inspection_summary(&id).await?;
                        index.replace(&id, Entry::new(image, summary, &index.tasks));
                    }
                }
            }
            let mut dirty = self.ordered.dirty.lock();
            if rebuild && dirty.catalog_revision == catalog_revision {
                dirty.rebuild = false;
            }
            if revision == dirty.revision {
                dirty.initialized = true;
                dirty.primed.clear();
                dirty.images.clear();
                dirty.rebuild = false;
                index.counts.clear();
                index.anchors.clear();
                index.grid = None;
                index.generation = uuid::Uuid::now_v7().to_string();
                return Ok(());
            }
        }
    }

    /// Reject a page whose marks were read across an invalidation boundary.
    pub async fn check_inspection_generation(&self, generation: &str) -> StorageResult<()> {
        let index = self.ordered.index.lock().await;
        let dirty = self.ordered.dirty.lock();
        if generation != index.generation || dirty.rebuild || !dirty.images.is_empty() {
            return Err(StorageError::StaleInspectionCursor);
        }
        Ok(())
    }

    pub async fn ordered_inspection(
        &self,
        metadata: &DatasetMetadata,
        mut query: InspectionQuery,
        admin_columns: bool,
    ) -> StorageResult<InspectionPage> {
        let limit = super::timeline::limit(query.limit.take())?;
        let cursor = query.cursor.take();
        let offset = query.offset.take();
        let seek = query.seek.take();
        let locate = query.locate.take();
        let navigator = std::mem::take(&mut query.navigator);
        let previews = std::mem::take(&mut query.previews);
        let layout = std::mem::take(&mut query.layout);
        // A seek-bound layout read fills missing placeholders, without another directory.
        if (layout && (previews || (!navigator && seek.is_none())))
            || offset.is_some() != seek.is_some()
            || (offset.is_some() && (cursor.is_some() || navigator))
            || (locate.is_some() && !navigator)
            || (navigator && cursor.is_some())
        {
            return Err(StorageError::InvalidAssignment(
                "invalid inspection position".into(),
            ));
        }
        query.search = query.search.trim().to_lowercase();
        let parse = |raw: &mut Option<String>| -> StorageResult<Option<Timestamp>> {
            let parsed = raw
                .as_ref()
                .map(|s| s.parse::<Timestamp>())
                .transpose()
                .map_err(|_| StorageError::InvalidAssignment("invalid UTC time".into()))?;
            *raw = parsed.map(|at| at.to_rfc3339());
            Ok(parsed)
        };
        let from = parse(&mut query.from)?;
        let until = parse(&mut query.until)?;
        if matches!((from,until), (Some(a),Some(b)) if a >= b) {
            return Err(StorageError::InvalidAssignment("invalid time range".into()));
        }
        let binding = blake3::hash(
            &serde_json::to_vec(&(&metadata.dataset_id, &query)).expect("serializable query"),
        )
        .to_hex()
        .to_string();
        let mut index = self.ordered.index.lock().await;
        self.refresh_order(&mut index, metadata).await?;
        let slot = match query.sort {
            InspectionSort::Path => 0,
            InspectionSort::LastChange => 1,
            InspectionSort::Status => 2,
        };
        let token = blake3::hash(format!("{}:{binding}", index.generation).as_bytes())
            .to_hex()
            .to_string();
        if seek.as_ref().is_some_and(|s| s != &token) {
            return Err(StorageError::StaleInspectionCursor);
        }
        let matches = |entry: &Entry| entry.matches(&query, &index.tasks, from, until);
        let grid = navigator && (layout || previews) && locate.is_none();
        let cached = grid && index.grid.as_ref().is_some_and(|g| g.seek == token);
        let mut directory = navigator.then(|| InspectionNavigator {
            seek: token,
            position: None,
            groups: Vec::new(),
            aspect_ratios: Vec::new(),
        });
        let mut total = index.counts.get(&binding).copied();
        const STRIDE: usize = 50;
        if cached {
            directory.clone_from(&index.grid);
            total = directory.as_ref().map(|d| d.aspect_ratios.len());
        } else if navigator || (offset.is_some() && !index.anchors.contains_key(&binding)) {
            let order = &index.ordered[slot];
            let iter: Box<dyn Iterator<Item = &Key>> = if query.descending {
                Box::new(order.iter().rev())
            } else {
                Box::new(order.iter())
            };
            let mut anchors = Vec::new();
            let mut count = 0usize;
            for (key, id) in iter {
                let entry = &index.entries[id];
                if !matches(entry) {
                    continue;
                }
                if let Some(directory) = &mut directory {
                    if previews || layout {
                        directory.aspect_ratios.push(entry.aspect_ratio);
                    }
                    if locate.as_deref() == Some(id.as_str()) {
                        directory.position = Some(count as u32);
                    }
                    let label = match query.sort {
                        InspectionSort::Path => "",
                        InspectionSort::LastChange => key.get(..10).unwrap_or_default(),
                        InspectionSort::Status => key.as_str(),
                    };
                    if directory.groups.len() <= 2048
                        && directory.groups.last().is_none_or(|g| g.label != label)
                    {
                        directory.groups.push(InspectionGroup {
                            start: count as u32,
                            label: label.to_owned(),
                        });
                    }
                }
                count += 1;
                if count.is_multiple_of(STRIDE) {
                    anchors.push(id.clone());
                }
            }
            if let Some(directory) = &mut directory
                && directory.groups.len() > 2048
            {
                directory.groups.clear();
            }
            if grid {
                index.grid.clone_from(&directory);
            }
            total = Some(count);
            if index.anchors.len() >= 8 && !index.anchors.contains_key(&binding) {
                index.anchors.pop_first();
            }
            index.anchors.insert(binding.clone(), anchors);
        }
        let matches = |entry: &Entry| entry.matches(&query, &index.tasks, from, until);
        let total = total.unwrap_or_else(|| index.entries.values().filter(|e| matches(e)).count());
        let offset = (offset.unwrap_or_default() as usize).min(total);
        let after = if offset >= STRIDE {
            let id = &index.anchors[&binding][offset / STRIDE - 1];
            Some((index.entries[id].keys[slot].clone(), id.clone()))
        } else {
            cursor
                .map(|raw| decode(&raw, &index, &binding, slot))
                .transpose()?
        };
        let bound = after.as_ref().map_or(Unbounded, Excluded);
        let order = &index.ordered[slot];
        let iter: Box<dyn Iterator<Item = &Key>> = if query.descending {
            Box::new(order.range((Unbounded, bound)).rev())
        } else {
            Box::new(order.range((bound, Unbounded)))
        };
        let mut rows = iter
            .filter(|(_, id)| matches(&index.entries[id]))
            .skip(offset % STRIDE);
        let page: Vec<_> = rows.by_ref().take(limit).collect();
        let next_cursor = rows
            .next()
            .and_then(|_| page.last())
            .map(|key| encode(&index.generation, &binding, key));
        let images = &index.images.as_ref().unwrap().images_by_hash;
        let items = page
            .into_iter()
            .map(|(_, id)| {
                let entry = &index.entries[id];
                let image = &images[&entry.hash];
                InspectionTile {
                    thumb_hash: None,
                    image_id: id.to_string(),
                    preview: (previews && entry.summary.classes.is_empty())
                        .then(InspectionPreview::default),
                    file_name: image.file_name.clone(),
                    admin: admin_columns.then(|| InspectionAdminColumns {
                        width: image.width,
                        height: image.height,
                        bytes: DecimalU64(image.byte_size),
                        canonical_path: image.canonical_path.clone(),
                        completed_workflows: index
                            .tasks
                            .iter()
                            .filter(|task| {
                                entry
                                    .summary
                                    .statuses
                                    .get(*task)
                                    .is_some_and(|s| s == "completed")
                            })
                            .count() as u32,
                    }),
                }
            })
            .collect();
        drop(rows);
        if index.counts.len() >= 128 && !index.counts.contains_key(&binding) {
            index.counts.pop_first();
        }
        index.counts.insert(binding, total);
        Ok(InspectionPage {
            workflow_names: metadata
                .tasks
                .iter()
                .map(|t| (t.task_id.to_string(), t.name.clone()))
                .collect(),
            items,
            next_cursor,
            navigator: directory,
            total: DecimalU64(total as u64),
            generation: index.generation.clone(),
        })
    }
}

// The tuple digest keeps admin paths out of a member's continuation token.
// Within a generation the id resolves back to exactly one tuple.
fn encode(generation: &str, binding: &str, key: &Key) -> String {
    let digest = blake3::hash(&serde_json::to_vec(&(generation, binding, key)).unwrap());
    URL_SAFE_NO_PAD.encode(serde_json::to_vec(&(key.1.as_str(), digest.to_hex().as_str())).unwrap())
}
fn decode(raw: &str, index: &Index, binding: &str, slot: usize) -> StorageResult<Key> {
    let stale = || StorageError::StaleInspectionCursor;
    let bytes = URL_SAFE_NO_PAD.decode(raw).map_err(|_| stale())?;
    let (id, _): (ImageId, String) = serde_json::from_slice(&bytes).map_err(|_| stale())?;
    let key = (
        index.entries.get(&id).ok_or_else(stale)?.keys[slot].clone(),
        id,
    );
    if encode(&index.generation, binding, &key) != raw {
        return Err(stale());
    }
    Ok(key)
}
