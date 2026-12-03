//! Exercise independent receive, worker and recovery processes on one host root.
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    os::unix::{fs::PermissionsExt, process::ExitStatusExt},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    thread,
};

use labello_deploy::create_release_manifest;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const TAG: &str = "v1.0.0";
const COMMIT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

struct Host {
    root: tempfile::TempDir,
    archive: Vec<u8>,
    binary: PathBuf,
}

impl Host {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        for dir in [
            "config",
            "caddy/live",
            "caddy/maintenance",
            "data/.labello-server",
        ] {
            fs::create_dir_all(root.path().join(dir)).unwrap();
        }
        let platform = root.path().join("systemctl");
        fs::write(
            &platform,
            r#"#!/bin/sh
set -eu
cd "$LABELLO_DEPLOY_ROOT"
case "$*" in
    *labello-caddy.service)
        mode=$(readlink caddy/current)
        echo "$mode" >> gateway-attempts
        if [ "$mode" = live ] && [ -f fail-live ]; then exit 1; fi
        echo "$mode" > gateway
        ;;
    "--user restart labello-server.service")
        if [ -f interrupt ]; then kill -KILL "$PPID"; fi
        ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(&platform, fs::Permissions::from_mode(0o755)).unwrap();
        let candidate = tempfile::tempdir().unwrap();
        let browser = candidate.path().join("browser");
        fs::create_dir(&browser).unwrap();
        let identity = json!({"releaseTag": TAG, "sourceCommit": COMMIT}).to_string();
        let mut inventory = String::new();
        for (name, bytes) in [("index.html", "fixture"), ("release.json", &identity)] {
            fs::write(browser.join(name), bytes).unwrap();
            inventory.push_str(&format!("{:x}  ./{}\n", Sha256::digest(bytes), name));
        }
        fs::write(browser.join("MANIFEST.sha256"), inventory).unwrap();
        fs::create_dir(candidate.path().join("server")).unwrap();
        let executable = candidate.path().join("server/labello-server");
        fs::write(&executable, "fixture").unwrap();
        fs::set_permissions(executable, fs::Permissions::from_mode(0o755)).unwrap();
        create_release_manifest(candidate.path(), TAG, COMMIT).unwrap();
        let mut archive = tar::Builder::new(Vec::new());
        archive.append_dir_all(".", candidate.path()).unwrap();
        Self {
            root,
            archive: archive.into_inner().unwrap(),
            binary: env!("CARGO_BIN_EXE_labello-deploy").into(),
        }
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(&self.binary);
        cmd.args(args)
            .env("LABELLO_DEPLOY_ROOT", self.root.path())
            .env(
                "LABELLO_DEPLOY_SYSTEMCTL",
                self.root.path().join("systemctl"),
            );
        cmd
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(args).output().unwrap()
    }

    fn receive(&self, id: &str) {
        let mut child = self
            .command(&["receive", id])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(&self.archive)
            .unwrap();
        assert!(child.wait().unwrap().success());
    }

    fn with_readiness(&self, id: &str) -> Output {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            for line in BufReader::new(&stream).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            let reply = json!({"ok":true,"service":"labello","releaseTag":TAG,"sourceCommit":COMMIT,
                "schemaVersion":4,"persistence":"ok","authentication":"ok"});
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{reply}"
            )
            .unwrap();
        });
        let result = self
            .command(&["worker", id])
            .env("LABELLO_DEPLOY_API_ADDRESS", addr.to_string())
            .output()
            .unwrap();
        // Fail promptly if the worker exited before contacting readiness.
        if !server.is_finished() {
            let _ = std::net::TcpStream::connect(addr);
        }
        server.join().unwrap();
        result
    }

    fn phase(&self, id: &str) -> Value {
        let output = self.run(&["status", id]);
        assert!(output.status.success());
        serde_json::from_slice::<Value>(&output.stdout).unwrap()["phase"].clone()
    }

    fn write(&self, path: &str, data: &str) {
        fs::write(self.root.path().join(path), data).unwrap();
    }

    fn assert_maintenance(&self) {
        assert_eq!(
            fs::read_link(self.root.path().join("caddy/current")).unwrap(),
            Path::new("maintenance")
        );
        assert_eq!(
            fs::read_to_string(self.root.path().join("gateway")).unwrap(),
            "maintenance\n"
        );
    }
}

const CONTROL: &str = "data/.labello-server/control";

#[test]
fn interrupted_owner_fences_a_second_worker_and_detects_a_later_admission() {
    let host = Host::new();
    host.receive("previous");
    assert!(host.with_readiness("previous").status.success());
    host.write(CONTROL, "before");
    host.receive("z-interrupted");
    host.receive("a-later");
    host.write("interrupt", "");
    assert_eq!(
        host.run(&["worker", "z-interrupted"]).status.signal(),
        Some(9)
    );
    assert_eq!(host.phase("z-interrupted"), "candidate_data_access_started");
    assert!(!host.run(&["worker", "a-later"]).status.success());
    assert_eq!(host.phase("a-later"), "received");

    // Reconstruct the overlapping durable journals left by an older manager
    // which inspected only its own request. Both journals come from real workers.
    let root = host.root.path();
    fs::rename(root.join("interrupt"), root.join("injected")).unwrap();
    let interrupted = root.join("requests/z-interrupted");
    let saved = root.join("saved-request");
    fs::rename(&interrupted, &saved).unwrap();
    assert!(host.with_readiness("a-later").status.success());
    fs::rename(saved, interrupted).unwrap();
    host.write(CONTROL, "admitted");
    assert!(!host.run(&["recover"]).status.success());
    assert_eq!(host.phase("z-interrupted"), "manual_recovery");
    assert_eq!(host.phase("a-later"), "complete");
    host.assert_maintenance();
    assert_eq!(fs::read_to_string(root.join(CONTROL)).unwrap(), "admitted");
}

#[test]
fn failed_live_reload_persists_maintenance_and_blocks_other_workers_after_recovery() {
    let host = Host::new();
    host.receive("first");
    host.write("fail-live", "");
    assert!(!host.with_readiness("first").status.success());
    assert_eq!(host.phase("first"), "manual_recovery");
    assert_eq!(
        fs::read_to_string(host.root.path().join("gateway-attempts")).unwrap(),
        "maintenance\nlive\nmaintenance\n"
    );
    host.assert_maintenance();
    host.write(CONTROL, "after admission");
    host.receive("second");
    // A previous manager could leave this link live even in manual recovery.
    let link = host.root.path().join("caddy/current");
    let stale = host.root.path().join("stale-link");
    std::os::unix::fs::symlink("live", &stale).unwrap();
    fs::rename(stale, link).unwrap();
    assert!(!host.run(&["recover"]).status.success());
    host.assert_maintenance();
    assert!(!host.run(&["worker", "second"]).status.success());
    assert_eq!(host.phase("second"), "received");
    assert_eq!(
        fs::read_to_string(host.root.path().join(CONTROL)).unwrap(),
        "after admission"
    );
}

#[test]
fn previous_admission_allows_the_current_owner_to_restore() {
    let host = Host::new();
    host.receive("previous");
    assert!(host.with_readiness("previous").status.success());
    host.write(CONTROL, "before candidate");
    host.receive("interrupted");
    host.write("interrupt", "");
    assert_eq!(
        host.run(&["worker", "interrupted"]).status.signal(),
        Some(9)
    );
    host.write(CONTROL, "candidate write");
    assert!(host.run(&["recover"]).status.success());
    assert_eq!(host.phase("interrupted"), "rolled_back");
    assert_eq!(
        fs::read_to_string(host.root.path().join(CONTROL)).unwrap(),
        "before candidate"
    );
}

#[test]
fn incomplete_inventory_closes_ingress_for_worker_and_boot_without_changing_data() {
    let host = Host::new();
    host.receive("interrupted");
    host.receive("queued");
    host.write(CONTROL, "backup contents");
    host.write("interrupt", "");
    assert_eq!(
        host.run(&["worker", "interrupted"]).status.signal(),
        Some(9)
    );
    let root = host.root.path();
    host.write(CONTROL, "candidate contents");
    let requests = root.join("requests");
    fs::create_dir(requests.join("partial")).unwrap();
    for args in [vec!["worker", "queued"], vec!["recover"]] {
        let live = root.join("caddy/stale");
        std::os::unix::fs::symlink("live", &live).unwrap();
        fs::rename(live, root.join("caddy/current")).unwrap();
        host.write("gateway", "live\n");
        if args == ["recover"] {
            host.write("requests/partial/journal.json", "truncated");
        }
        assert!(!host.run(&args).status.success());
        host.assert_maintenance();
        assert_eq!(host.phase("queued"), "received");
        assert_eq!(host.phase("interrupted"), "candidate_data_access_started");
        assert_eq!(
            fs::read_to_string(root.join(CONTROL)).unwrap(),
            "candidate contents"
        );
    }
}

/// Supply the original WP44 worker from commit 5bb459bf to reproduce both
/// legacy writes. The regular suite covers the same incomplete inventory above.
#[test]
#[ignore = "requires LABELLO_LEGACY_DEPLOY compiled from 5bb459bf"]
fn legacy_live_reload_failure_and_interrupted_receipt_close_ingress() {
    let mut host = Host::new();
    let candidate = host.binary.clone();
    host.binary = std::env::var_os("LABELLO_LEGACY_DEPLOY")
        .expect("legacy executable")
        .into();
    host.receive("admitted");
    host.write("fail-live", "");
    assert!(!host.with_readiness("admitted").status.success());
    assert_eq!(host.phase("admitted"), "manual_recovery");
    let root = host.root.path();
    assert_eq!(
        fs::read_link(root.join("caddy/current")).unwrap(),
        Path::new("live")
    );
    host.write(CONTROL, "admitted bytes");

    // Keep stdin open so the old receiver blocks while unpacking. Kill the real
    // process after its candidate directory is visible but before publication.
    let mut receiver = host
        .command(&["receive", "partial"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let partial = root.join("requests/partial");
    let start = std::time::Instant::now();
    while !partial.join("candidate").is_dir() && start.elapsed() < std::time::Duration::from_secs(5)
    {
        thread::sleep(std::time::Duration::from_millis(10));
    }
    receiver.kill().unwrap();
    assert_eq!(receiver.wait().unwrap().signal(), Some(9));
    assert!(partial.join("candidate").is_dir());
    assert!(!partial.join("journal.json").exists());

    host.binary = candidate;
    let attempts = fs::read_to_string(root.join("gateway-attempts")).unwrap();
    assert!(!host.run(&["recover"]).status.success());
    host.assert_maintenance();
    assert_eq!(
        fs::read_to_string(root.join("gateway-attempts")).unwrap(),
        attempts + "maintenance\n"
    );
    assert_eq!(host.phase("admitted"), "manual_recovery");
    assert_eq!(
        fs::read_to_string(root.join(CONTROL)).unwrap(),
        "admitted bytes"
    );
    assert!(!partial.join("journal.json").exists());
}
