mod replay;
use labello_storage::{DatasetRepository, PoseMappingChoice};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::{env, error::Error, path::PathBuf};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let mut args = env::args_os().skip(1);
    let mode = args.next();
    let root = PathBuf::from(args.next().ok_or("expected a dataset directory")?);
    if mode.as_deref() == Some(std::ffi::OsStr::new("verify")) {
        let after = args.next().ok_or("expected an upgraded rehearsal copy")?;
        let selections: Vec<labello_domain::ExportOptions> = if let Some(file) = args.next() {
            serde_json::from_reader(std::fs::File::open(file)?)?
        } else {
            Vec::new()
        };
        let _baseline_lock = lock_copy(&root)?;
        let after = PathBuf::from(after);
        let _candidate_lock = lock_copy(&after)?;
        if args.next().is_some() {
            return Err("unexpected trailing arguments".into());
        }
        DatasetRepository::new(root)
            .verify_v4_copy(&DatasetRepository::new(after), &selections)
            .await?;
        println!(
            "Dataset files, private server files, snapshot references, replay, statistics, completion counts and export manifests match."
        );
        return Ok(());
    }
    let _lock = lock_copy(&root)?;
    if mode.as_deref() == Some(std::ffi::OsStr::new("map-plan")) {
        let path = args.next().ok_or("expected an approved mapping plan")?;
        if args.next().is_some() {
            return Err("unexpected trailing arguments".into());
        }
        let entries: Vec<PlanEntry> =
            serde_json::from_reader(std::io::BufReader::new(std::fs::File::open(path)?))
                .map_err(|_| "invalid mapping plan")?;
        let choices = entries
            .into_iter()
            .map(|entry| PoseMappingChoice {
                task: entry.task,
                image: entry.image,
                revision: entry.revision,
                slots: entry.slots.unwrap_or_default().0,
            })
            .collect();
        DatasetRepository::new(root).map_v4_plan(choices).await?;
        return Ok(());
    }
    if mode.as_deref() == Some(std::ffi::OsStr::new("map")) {
        let mut values = args.map(|arg| arg.into_string().map_err(|_| "invalid mapping argument"));
        let task = values.next().ok_or("expected task")??;
        let image = values.next().ok_or("expected image")??;
        let revision = values.next().ok_or("expected revision digest")??;
        let slots = match values.next().transpose()? {
            Some(file) => serde_json::from_reader(std::fs::File::open(file)?)?,
            None => Default::default(),
        };
        if values.next().is_some() {
            return Err("unexpected trailing arguments".into());
        }
        DatasetRepository::new(root)
            .map_v4(task.into(), image.into(), &revision, slots)
            .await?;
        return Ok(());
    }
    if mode.as_deref() == Some(std::ffi::OsStr::new("activate")) {
        let path = args.next().ok_or("expected old-release replay capture")?;
        if args.next().is_some() {
            return Err("unexpected trailing arguments".into());
        }
        let before = serde_json::from_reader(std::fs::File::open(path)?)
            .map_err(|_| "invalid replay capture")?;
        let after = replay::capture(&root)
            .await
            .map_err(|_| "candidate replay failed")?;
        replay::compare(before, after)?;
        DatasetRepository::new(root).activate_v4().await?;
        return Ok(());
    }
    if args.next().is_some() {
        return Err("unexpected trailing arguments".into());
    }
    let repository = DatasetRepository::new(root);
    let report = match mode.as_deref().and_then(|value| value.to_str()) {
        Some("report") => repository.v4_report().await?,
        Some("upgrade") => {
            let report = repository.upgrade_v4().await?;
            for warning in repository.v4_palette_capacity_warnings().await? {
                eprintln!("paletteCapacity: classes {} and {}, OKLab distance {}",
                    warning.class_id, warning.other_class_id, warning.distance);
            }
            report
        }
        _ => return Err(
            "usage: labello-upgrade report|upgrade DATASET, activate DATASET BASELINE_CAPTURE, map DATASET TASK IMAGE REVISION [SLOTS_JSON], map-plan DATASET PLAN_JSON, or verify BASELINE CANDIDATE [SELECTIONS]"
                .into(),
        ),
    };
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}

fn lock_copy(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    let lock = std::fs::File::open(path)?;
    fs2::FileExt::try_lock_exclusive(&lock)?;
    Ok(lock)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanEntry {
    task: labello_domain::TaskId,
    image: labello_domain::ImageId,
    revision: String,
    slots: Option<Slots>,
}

#[derive(Default)]
struct Slots(BTreeMap<String, Option<String>>);

// In an approved plan, a repeated name must not silently overwrite a decision.
impl<'de> Deserialize<'de> for Slots {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = Slots;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a mapping for each unique source slot")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut values: A,
            ) -> Result<Self::Value, A::Error> {
                let mut slots = Slots::default();
                while let Some((key, value)) = values.next_entry()? {
                    if slots.0.insert(key, value).is_some() {
                        return Err(serde::de::Error::custom("duplicate source slot"));
                    }
                }
                Ok(slots)
            }
        }
        deserializer.deserialize_map(Visitor)
    }
}

#[test]
fn plans_reject_ambiguous_decisions_and_unrecognised_fields() {
    for entry in [
        r#"{"task":"p","image":"i","revision":"r","slots":{"a":null,"a":"b"}}"#,
        r#"{"task":"p","image":"i","revision":"r","mapping":{}}"#,
        r#"{"task":"p","image":"i","revision":"r","revision":"s"}"#,
    ] {
        assert!(serde_json::from_str::<PlanEntry>(entry).is_err());
    }
    for entry in [
        r#"{"task":"p","image":"i","revision":"r"}"#,
        r#"{"task":"p","image":"i","revision":"r","slots":null}"#,
        r#"{"task":"p","image":"i","revision":"r","slots":{"a":null,"b":"target"}}"#,
    ] {
        assert!(serde_json::from_str::<PlanEntry>(entry).is_ok());
    }
}
