//! Bounded reads of administrator-configured tutorial images.
use std::path::Path;

pub fn tutorial_content_type(path: &str) -> Option<&'static str> {
    if path.len() > 4096
        || path.trim() != path
        || path.contains(['\\', ':'])
        || path.bytes().any(|b| b.is_ascii_control())
        || path
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.') || part.len() > 255)
    {
        return None;
    }
    match Path::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// Open the dataset and every descendant relative to the trusted server root.
#[cfg(target_os = "linux")]
pub fn read_image(
    root: &Path,
    dataset: &labello_domain::DatasetId,
    path: &str,
) -> Option<(&'static str, Vec<u8>)> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    use std::{fs::File, io::Read};
    const LIMIT: u64 = 8 * 1024 * 1024;
    dataset.validate_path_segment().ok()?;
    let mime = tutorial_content_type(path)?;
    let root = File::open(root).ok()?;
    let file = File::from(
        openat2(
            &root,
            Path::new(dataset.as_str()).join(path),
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
            Mode::empty(),
            ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
        )
        .ok()?,
    );
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > LIMIT || infer::get(&bytes)?.mime_type() != mime {
        return None;
    }
    Some((mime, bytes))
}

#[cfg(not(target_os = "linux"))]
pub fn read_image(
    _: &Path,
    _: &labello_domain::DatasetId,
    _: &str,
) -> Option<(&'static str, Vec<u8>)> {
    None
}
