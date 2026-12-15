#!/usr/bin/env bash

set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repository_root"

test_runner="cargo"

usage() {
    cat <<'EOF'
Usage: ./scripts/verify.sh <command> [comparison-base] [ci-stage]

Commands:
  changed [base]  Run the required local profile for changes since base plus
                  local changes. A docs/web-only change runs the static and
                  unit web checks; its broad browser suites run in hosted
                  Testing. Any other web-selecting change runs them locally.
                  A clean success records a worktree-local baseline.
  delta <sha>     Check corrections since a clean changed run (full head SHA).
                  Requires an ancestor, a stable base and a clean checkout.
  evidence [collect|validate|render]
                  Manage this head's private PR draft (default collect).
                  See python3 scripts/pr-evidence.py --help for the schema.
  ci <base>       Run the complete CI profile sequentially with cargo-nextest.
  ci <base> <stage>
                  Run one CI stage: audit, plan, format, clippy,
                  workspace-tests, doctests, web, web-lint, web-checks,
                  web-scenarios-{1..5}, or web-live-{1..3}.
  baseline        Run the required non-browser repository baseline.
  all             Run the baseline and web client checks.
  web             Run the complete web client stage locally, as CI does.
  browser <scenarios|live> [playwright-args...]
                  Run a focused Playwright suite under the browser lock.
  plan [base]     Print the local checks that changed would select.
  docs            Run the documentation-only checks.
  audit           Audit workflow/docs synchronization and path classification.
  classify [base] Print the risk profiles selected for the changed paths.
EOF
}

run() {
    printf '+ '
    printf '%q ' "$@"
    printf '\n'
    "$@"
}

require_literal() {
    local file="$1"
    local literal="$2"

    if ! grep -Fq -- "$literal" "$file"; then
        printf 'ci audit: %s must contain: %s\n' "$file" "$literal" >&2
        return 1
    fi
}

reject_literal() {
    local file="$1"
    local literal="$2"

    if grep -Fq -- "$literal" "$file"; then
        printf 'ci audit: %s must not contain: %s\n' "$file" "$literal" >&2
        return 1
    fi
}

require_before() {
    local file="$1"
    local first="$2"
    local second="$3"
    local first_line
    local second_line

    first_line="$(grep -nF -m1 -- "$first" "$file" | cut -d: -f1)"
    second_line="$(grep -nF -m1 -- "$second" "$file" | cut -d: -f1)"
    if [[ -z "$first_line" || -z "$second_line" || "$first_line" -ge "$second_line" ]]; then
        printf 'ci audit: %s must contain %s before %s\n' "$file" "$first" "$second" >&2
        return 1
    fi
}

profiles_for_path() {
    local path="$1"

    case "$path" in
        crates/labello-contract/*|crates/labello-api/openapi.json)
            # The web client consumes the generated declarations and recorded fixtures.
            printf '%s\n' api web
            ;;
        *.md|LICENSE|docs/*|.agents/*|.claude/skills|.github/pull_request_template.md)
            printf '%s\n' docs
            ;;
        crates/labello-domain/*)
            printf '%s\n' domain
            ;;
        crates/labello-inference/*)
            printf '%s\n' domain api web
            ;;
        crates/labello-storage/*|assets/*)
            # Root assets supply the offline export reader. The app owns its web assets.
            printf '%s\n' storage
            ;;
        crates/labello-api/*|apps/labello-server/*|labello.server.example.toml)
            printf '%s\n' api
            ;;
        crates/labello-wire/*)
            printf '%s\n' api web
            ;;
        apps/labello-web/*)
            printf '%s\n' web
            ;;
        clippy.toml|Cargo.toml|Cargo.lock|rust-toolchain.toml|.gitignore|scripts/*|.github/workflows/*|deployment/*|tools/*)
            printf '%s\n' infrastructure web
            ;;
        *)
            return 1
            ;;
    esac
}

default_comparison_base() {
    if git rev-parse --verify --quiet origin/main >/dev/null; then
        printf '%s\n' origin/main
    elif git rev-parse --verify --quiet main >/dev/null; then
        printf '%s\n' main
    elif git rev-parse --verify --quiet HEAD^ >/dev/null; then
        printf '%s\n' HEAD^
    else
        printf '%s\n' HEAD
    fi
}

diff_paths() {
    local status source path
    git diff --name-status -z -M -C --find-copies-harder "$@" -- |
        while IFS= read -r -d '' status; do
            case "$status" in
                [RC][0-9][0-9][0-9])
                    IFS= read -r -d '' source || return 1
                    printf '%s\0' "$source"
                    ;;
                A|D|M|T|U) ;;
                *)
                    printf 'ci classification: unexpected Git status: %s\n' "$status" >&2
                    return 1
                    ;;
            esac
            IFS= read -r -d '' path || return 1
            printf '%s\0' "$path"
        done
}

changed_paths() {
    local base="$1"
    if [[ $# == 2 ]]; then
        # Reconstruct a historical receipt without the current checkout.
        diff_paths "$base...$2"
        return
    fi
    diff_paths "$base...HEAD" || return 1
    diff_paths --cached || return 1
    diff_paths || return 1
    git ls-files -z --others --exclude-standard
}

classify_changes() {
    local path profiles

    profiles="$(changed_paths "$@" |
        while IFS= read -r -d '' path; do
            profiles_for_path "$path" || {
                printf 'ci classification: unclassified path: %s\n' "$path" >&2
                return 1
            }
        done | sort -u)" || return 1
    printf '%s\n' "${profiles:-baseline}"
}

audit() {
    run bash -n scripts/verify.sh
    run bash -n scripts/frozen-reader.sh
    run bash -n deployment/release/stage-cutover
    run git diff --check
    run python3 -B scripts/docs.py check
    run python3 -B docs/archive/plans/frontend-rewrite/ledger/check.py
    run python3 -B -m unittest discover -s scripts -p 'test_*.py'

    require_literal README.md './scripts/verify.sh changed origin/main'
    require_literal CONTRIBUTING.md './scripts/verify.sh changed origin/main'
    require_literal AGENTS.md './scripts/verify.sh changed origin/main'
    require_literal docs/verification.md './scripts/verify.sh changed origin/main'
    require_literal .github/workflows/ci.yml './scripts/verify.sh ci "$CI_BASE_SHA" plan'
    require_literal .github/workflows/ci.yml 'name: Testing'
    require_literal .github/workflows/ci.yml 'if: always()'
    require_literal .github/workflows/ci.yml 'require_result web "$WEB_REQUIRED" "$WEB_RESULT"'
    require_literal .github/workflows/ci.yml './scripts/verify.sh ci "$CI_BASE_SHA" "web-$WEB_STAGE"'
    require_literal .github/workflows/ci.yml 'uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1'
    require_literal .github/workflows/ci.yml 'node-version-file: apps/labello-web/.nvmrc'
    require_literal .github/workflows/ci.yml 'uses: Swatinem/rust-cache@6323deb102c322ba6fcbdcafc7e3dddab59af2b6'
    require_literal .github/workflows/ci.yml 'cache-bin: false'
    require_literal .github/workflows/ci.yml 'uses: taiki-e/install-action@5b4d68e2e660441203ab128a23676f1e4faf1532'
    require_literal .github/workflows/ci.yml 'tool: cargo-nextest@0.9.143'
    require_literal .github/workflows/ci.yml 'fallback: none'
    require_literal docs/verification.md 'required `Testing` status check'
    require_literal .github/pull_request_template.md '## Acceptance criteria and evidence'
    local image_workflow=.github/workflows/release-image.yml
    require_literal "$image_workflow" 'workflow_dispatch:'
    require_literal "$image_workflow" "github.ref == 'refs/heads/main'"
    require_literal "$image_workflow" "github.repository == 'HULKs/labello'"
    require_literal "$image_workflow" 'environment: release'
    require_literal "$image_workflow" 'contents: read'
    require_literal "$image_workflow" 'packages: write'
    require_literal "$image_workflow" 'persist-credentials: false'
    require_literal "$image_workflow" '< deployment/release/Containerfile'
    require_literal "$image_workflow" 'containerimage.digest'
    require_literal "$image_workflow" '^sha256:[0-9a-f]{64}$'
    reject_literal "$image_workflow" 'push:'
    reject_literal "$image_workflow" 'pull_request'
    reject_literal "$image_workflow" 'contents: write'
    reject_literal "$image_workflow" 'repository_dispatch'
    reject_literal "$image_workflow" 'LABELLO_RELEASE_BUILD_IMAGE'
    require_literal .github/workflows/release.yml 'workflow_dispatch:'
    require_literal .github/workflows/release.yml "if: github.ref == 'refs/heads/main'"
    require_literal .github/workflows/release.yml 'group: Default'
    require_literal .github/workflows/release.yml 'labels: [self-hosted, linux, x64]'
    require_literal .github/workflows/release.yml 'options: --user 1000:1000'
    require_literal .github/workflows/release.yml 'CARGO_HOME: /github/home/.cargo'
    require_literal .github/workflows/release.yml 'deployment/release/stage-cutover "$VERSION" "$candidate"'
    require_literal deployment/release/stage-cutover 'profile.release.package.labello-server.strip="symbols"'
    require_before .github/workflows/release.yml 'name: Verify runner-compatible container ownership' 'name: Check out main'
    require_literal .github/workflows/release.yml 'shell: bash'
    require_before .github/workflows/release.yml 'git config --global --add safe.directory "$GITHUB_WORKSPACE"' 'git fetch --no-tags origin main'
    reject_literal .github/workflows/release.yml 'LABELLO_RELEASE_RUNNER'
    require_literal .github/workflows/release.yml 'test "$GITHUB_SHA" = "$source_commit"'
    require_literal .github/workflows/release.yml 'actions/attest-build-provenance@977bb373ede98d70efdf65b84cb5f73e068dcc2a'
    require_literal .github/workflows/release.yml 'isImmutable == true'
    require_literal .github/workflows/release.yml 'event_type=stable-release-published'
    require_literal .github/workflows/deploy.yml 'repository_dispatch:'
    require_literal .github/workflows/deploy.yml 'gh_2.97.0_linux_amd64.tar.gz'
    require_literal .github/workflows/deploy.yml 'a2c9b8497e1f85b1ad0dfcb78b5a622e098801b8e461e459e88e1ee12f018112'
    require_literal .github/workflows/deploy.yml '/var/lib/labello/bin/labello-deploy verify-release \'
    require_before .github/workflows/deploy.yml 'gh attestation verify "$download/$asset"' '/var/lib/labello/bin/labello-deploy verify-release \'
    require_literal .github/workflows/deploy.yml '/var/lib/labello/bin/labello-deploy receive "$request_id"'
    require_literal .github/workflows/deploy.yml '/var/lib/labello/bin/labello-deploy status "$request_id"'
    reject_literal .github/workflows/deploy.yml 'ssh'
    reject_literal .github/workflows/deploy.yml 'sudo'
    reject_literal .github/workflows/deploy.yml 'apt-get'
    reject_literal .github/workflows/deploy.yml 'container:'
    reject_literal .github/workflows/deploy.yml 'python'
    reject_literal .github/workflows/deploy.yml 'Python'
    require_literal docs/deployment.md 'Routine deployment is rootless.'
    require_literal docs/deployment.md '`candidate_data_access_started`'
    require_literal docs/deployment.md '`admission_started`'

    local baseline_command
    while IFS= read -r baseline_command; do
        require_literal scripts/verify.sh "$baseline_command"
        require_literal docs/verification.md "$baseline_command"
    done <<'EOF'
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo test --locked --workspace --all-features
EOF

    local ci_test_command
    while IFS= read -r ci_test_command; do
        require_literal scripts/verify.sh "$ci_test_command"
        require_literal docs/verification.md "$ci_test_command"
    done <<'EOF'
cargo nextest run --locked --workspace --all-features
cargo test --locked --workspace --all-features --doc
EOF

    local web_command
    while IFS= read -r web_command; do
        require_literal scripts/verify.sh "$web_command"
        require_literal docs/verification.md "$web_command"
    done <<'EOF'
cargo build --locked -p labello-server
cargo build --locked -p labello-storage --bins
npm ci
npm run check
npm run lint
npx playwright install chromium
npm run test:unit
npm run build
npm run check:bundle
npm run test:e2e
npm run test:e2e:live
EOF

    local ci_stage
    while IFS= read -r ci_stage; do
        require_literal .github/workflows/ci.yml "./scripts/verify.sh ci \"\$CI_BASE_SHA\" $ci_stage"
    done <<'EOF'
audit
plan
format
clippy
workspace-tests
doctests
EOF

    local tracked_path
    while IFS= read -r tracked_path; do
        if ! profiles_for_path "$tracked_path" >/dev/null; then
            printf 'ci audit: tracked path has no risk profile: %s\n' "$tracked_path" >&2
            return 1
        fi
    done < <(git ls-files)
}

docs_checks() {
    audit
    printf '%s\n' 'Documentation-only profile: complete the content, local-link, and anchor review recorded in the handoff.'
}

format_check() {
    run cargo fmt --all -- --check
}

clippy_check() {
    run python3 -B scripts/check-api-ownership.py
    run cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
}

workspace_tests() {
    run ./scripts/contract-types.sh check
    case "$test_runner" in
        cargo)
            run cargo test --locked --workspace --all-features
            ;;
        nextest)
            run cargo nextest run --locked --workspace --all-features
            ;;
        *)
            printf 'unsupported verification test runner: %s\n' "$test_runner" >&2
            return 1
            ;;
    esac
}

doctests() {
    # Nextest does not execute rustdoc test binaries on stable Rust.
    run cargo test --locked --workspace --all-features --doc
}

baseline() {
    audit
    format_check
    clippy_check
    workspace_tests
    if [[ "$test_runner" == nextest ]]; then
        doctests
    fi
}

# Browser suites from every worktree of this clone share one lock, so
# concurrent agents queue instead of contending for the same host.
with_browser_lock() {
    local lock
    lock="$(git rev-parse --path-format=absolute --git-common-dir)/labello-browser-suite.lock"
    if ! command -v flock >/dev/null; then
        printf '%s\n' 'warning: flock is unavailable; browser suites are not serialized.' >&2
        "$@"
        return
    fi
    (
        if ! flock -n 9; then
            printf 'Waiting for the browser suite lock held by another run: %s\n' "$lock" >&2
            flock 9
        fi
        "$@"
    ) 9>"$lock"
}

web_static_checks() {
    run npm ci
    run npm run check
    run npm run lint
    run npx playwright install chromium
}

web_browser_suites() {
    run npm run test:unit
    run npm run build
    run npm run check:bundle
    if [[ "$1" == full ]]; then
        run npm run test:e2e
        run npm run test:e2e:live
    fi
}

web_checks() {
    local scope="${1:-full}"
    if [[ "$scope" == full ]]; then
        # The live journeys start the debug server built from this checkout and
        # upgrade one dataset to v4 with the operator tools.
        run cargo build --locked -p labello-server
        run cargo build --locked -p labello-storage --bins
    fi
    (
        cd apps/labello-web
        web_static_checks
        with_browser_lock web_browser_suites "$scope"
    )
    if [[ "$scope" != full ]]; then
        printf '%s\n' 'Broad browser suites (npm run test:e2e, npm run test:e2e:live) were not run locally; the hosted Testing web job runs them on the exact head. Run focused journeys with ./scripts/verify.sh browser.'
    fi
}

ci_live_build() {
    # Keep debug assertions, but avoid the debug info and a second compilation
    # of storage with a different feature set. Only dependencies cross builds.
    run ./scripts/frozen-reader.sh --ci
    CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 run cargo build --locked \
        --target-dir target/web-live -p labello-server -p labello-storage --bins
}

ci_web_stage() (
    local stage="$1" build_pid
    if [[ "$stage" == web-live-* ]]; then
        export LABELLO_SERVER_BIN="$PWD/target/web-live/debug/labello-server"
        ci_live_build &
        build_pid=$!
        # Reap the build even if npm or the browser install fails first.
        trap 'wait "$build_pid"' EXIT
    fi
    cd apps/labello-web
    run npm ci
    if [[ "$stage" == web-lint ]]; then
        run npm run lint
        return
    fi
    run npx playwright install chromium
    case "$stage" in
        web-checks)
            run npm run check
            with_browser_lock web_browser_suites static
            ;;
        web-scenarios-*)
            with_browser_lock run npm run test:e2e -- --fully-parallel --shard="${stage##*-}/5"
            ;;
        web-live-*)
            wait "$build_pid"
            trap - EXIT
            with_browser_lock run npm run test:e2e:live -- --shard="${stage##*-}/3"
            ;;
    esac
)

focused_browser() {
    local suite="${1:-}"
    shift || true
    case "$suite" in
        scenarios)
            (cd apps/labello-web && with_browser_lock run npm run test:e2e -- "$@")
            ;;
        live)
            run cargo build --locked -p labello-server
            run cargo build --locked -p labello-storage --bins
            (cd apps/labello-web && with_browser_lock run npm run test:e2e:live -- "$@")
            ;;
        *)
            usage >&2
            return 2
            ;;
    esac
}

# Documentation and the web client have their own complete profiles. Any
# other path needs the Rust baseline.
needs_baseline() {
    grep -qvxE 'docs|web' <<<"$1"
}

# Local web scope: none, static (docs/web-only changes, whose broad browser
# suites the required hosted Testing job runs) or full (every other change
# that selects the web profile).
local_web_scope() {
    local profiles="$1"
    if ! grep -qx web <<<"$profiles"; then
        printf '%s\n' none
    elif [[ "$test_runner" == nextest ]] || needs_baseline "$profiles"; then
        printf '%s\n' full
    else
        printf '%s\n' static
    fi
}

local_plan() {
    local profiles baseline_required=false
    profiles="$(classify_changes "$1")"
    if needs_baseline "$profiles"; then
        baseline_required=true
    fi
    printf 'baseline=%s\n' "$baseline_required"
    printf 'web=%s\n' "$(local_web_scope "$profiles")"
}

changed() {
    local base="$1"
    local profiles web_scope

    profiles="$(classify_changes "$base")"
    printf 'Selected risk profiles relative to %s:\n%s\n' "$base" "$profiles"

    if [[ "$profiles" == docs ]]; then
        docs_checks
        return
    fi

    if needs_baseline "$profiles"; then
        baseline
    else
        audit
    fi
    web_scope="$(local_web_scope "$profiles")"
    if [[ "$web_scope" != none ]]; then
        web_checks "$web_scope"
    fi

    printf '%s\n' 'Machine checks passed. Complete the profile-specific review and evidence in docs/verification.md.'
}

ci_plan() {
    local base="$1"
    local profiles
    local baseline_required=true
    local web_required=false

    profiles="$(classify_changes "$base")"
    # The main ruleset names every worker, including each web matrix job.
    # A skipped matrix does not produce those named checks.
    if [[ "${GITHUB_BASE_REF:-}" == main ]]; then
        web_required=true
    else
        if ! needs_baseline "$profiles"; then
            baseline_required=false
        fi
        if grep -qx web <<<"$profiles"; then
            web_required=true
        fi
    fi

    printf 'baseline=%s\n' "$baseline_required"
    printf 'web=%s\n' "$web_required"
}

ci_stage() {
    local base="$1"
    local stage="$2"

    test_runner="nextest"
    case "$stage" in
        audit)
            audit
            ;;
        plan)
            ci_plan "$base"
            ;;
        format)
            format_check
            ;;
        clippy)
            clippy_check
            ;;
        workspace-tests)
            workspace_tests
            ;;
        doctests)
            doctests
            ;;
        web)
            web_checks full
            ;;
        web-lint|web-checks|web-scenarios-[1-5]|web-live-[1-3])
            ci_web_stage "$stage"
            ;;
        *)
            printf 'unsupported CI verification stage: %s\n' "$stage" >&2
            usage >&2
            return 2
            ;;
    esac
}

command="${1:-}"
case "$command" in
    --help|-h)
        usage
        ;;
    changed)
        exec python3 -B scripts/verify_run.py changed "${2:-$(default_comparison_base)}"
        ;;
    delta)
        exec python3 -B scripts/verify_run.py "$@"
        ;;
    evidence)
        shift
        if [[ $# == 0 ]]; then set -- collect; fi
        exec python3 -B scripts/pr-evidence.py "$@"
        ;;
    # Internal stages used by verify_run.py. None issues its own receipt.
    _changed)
        changed "$2"
        ;;
    _profiles)
        classify_changes "$2" "$3"
        ;;
    _delta-web)
        audit
        (cd apps/labello-web && web_static_checks)
        ;;
    ci)
        if [[ $# -lt 2 || $# -gt 3 ]]; then
            usage >&2
            exit 2
        fi
        if [[ $# -eq 3 ]]; then
            ci_stage "$2" "$3"
        else
            test_runner="nextest"
            changed "$2"
        fi
        ;;
    baseline)
        baseline
        ;;
    all)
        baseline
        web_checks full
        ;;
    web)
        audit
        web_checks full
        ;;
    browser)
        shift
        focused_browser "$@"
        ;;
    plan)
        local_plan "${2:-$(default_comparison_base)}"
        ;;
    docs)
        docs_checks
        ;;
    audit)
        audit
        ;;
    classify)
        classify_changes "${2:-$(default_comparison_base)}"
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac
