use labello_storage::DatasetRepository;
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
        println!("Replay, statistics, completion counts and export manifests match.");
        return Ok(());
    }
    let _lock = lock_copy(&root)?;
    if args.next().is_some() {
        return Err("unexpected trailing arguments".into());
    }
    let repository = DatasetRepository::new(root);
    let report = match mode.as_deref().and_then(|value| value.to_str()) {
        Some("report") => repository.v4_report().await?,
        Some("upgrade") => repository.upgrade_v4().await?,
        Some("activate") => {
            repository.activate_v4().await?;
            return Ok(());
        }
        _ => return Err(
            "usage: labello-upgrade report|upgrade|activate DATASET or verify BASELINE CANDIDATE"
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
