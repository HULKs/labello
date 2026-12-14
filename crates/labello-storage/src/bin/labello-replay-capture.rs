mod replay;
use replay::{capture, compare};
use std::{error::Error, fs, path::Path, process::ExitCode};
type Result<T> = std::result::Result<T, Box<dyn Error>>;

async fn run() -> Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match args.as_slice() {
        [dataset] => {
            let lock = fs::File::open(dataset)?;
            fs2::FileExt::try_lock_exclusive(&lock)?;
            let report = capture(Path::new(dataset)).await?;
            serde_json::to_writer(std::io::stdout().lock(), &report)?;
        }
        [mode, dataset] if mode == "normalize" => {
            let lock = fs::File::open(dataset)?;
            fs2::FileExt::try_lock_exclusive(&lock)?;
            labello_storage::DatasetRepository::new(Path::new(dataset))
                .load_dataset_config()
                .await?;
        }
        [mode, before, after] if mode == "compare" => compare(
            serde_json::from_reader(fs::File::open(before)?)?,
            serde_json::from_reader(fs::File::open(after)?)?,
        )?,
        _ => return Err("invalid arguments".into()),
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    if run().await.is_err() {
        // Parser and storage errors can contain paths or fragments of records.
        eprintln!("Replay capture or comparison failed");
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}
