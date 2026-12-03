# Port pi-autoresearch to a Harness-Agnostic Agent Skill (`autoresearch-skill`)

This ExecPlan is a living document. The sections `Progress`, `Surprises & Discoveries`, `Decision Log`, and `Outcomes & Retrospective` must be kept up to date as work proceeds. This plan follows the ExecPlan standard (self-contained, prose-first, outcome-anchored, with independently verifiable milestones) from `BrokkAi/mjolnir/.agents/PLANS.md`.


## Purpose / Big Picture

Today, `/home/jonathan/Projects/pi-autoresearch` (v2.2.0, MIT licensed) implements an autonomous experiment loop—edit code, benchmark, run correctness checks, decide keep or discard (for a single metric or a multi-objective Pareto frontier), commit clean code on keep, snapshot and revert non-keep attempts, emit coaching tips, and finalize kept commits into reviewable branches—but couples its execution engine to Pi's host extension API (`ExtensionAPI`, Pi session-tree custom entries, Pi TUI overlays, and Pi event hooks). That coupling prevents Claude Code, Codex, Antigravity, OpenCode, Kimi, Grok, Muse, and standalone CLI users from using it.

After completing this plan, `/home/jonathan/Projects/autoresearch-skill` will exist as a standalone Git repository containing a single, self-contained Agent Skill at `skills/autoresearch/`. Any coding agent on POSIX (Linux or macOS) with a shell tool, Node.js >= 20, `git`, and `bash` can load `skills/autoresearch/SKILL.md` and run an autonomous optimization loop through a zero-dependency Node ESM command-line tool (`skills/autoresearch/scripts/autoresearch.mjs`) plus the portable branch finalizer (`skills/autoresearch/scripts/finalize.sh`). A human can verify it working end-to-end by running `npm test` (which executes all ported unit tests, comprehensive end-to-end CLI and crash-recovery tests in `tests/cli.test.mjs` against real temporary Git repositories and linked worktrees, and `tests/finalize_test.sh`) and by running `node skills/autoresearch/scripts/autoresearch.mjs doctor`.

Out of scope by explicit user decision: the local browser dashboard (`assets/template.html` and HTTP/SSE server), Pi TUI widgets/overlays/shortcuts, a bespoke clean-turn auto-resume daemon (users run the skill under a `/goal`-capable harness while Mjolnir handles provider, quota, auth, and restart recovery), a Mjolnir-side cross-harness hook/compaction framework (documented separately in `BrokkAi/mjolnir#1727`), a git-branch session checkpoint mechanism for `.auto/` (the skill remains purely standalone without Mjolnir-specific persistence leakage; git-only snapshotting limitations are documented), legacy flat `autoresearch.*` layout support, and a repo-root `install.sh` helper (two `ln -s` / `cp -r` lines in `README.md` suffice).


## Progress

- [x] (2026-12-03 00:38Z) Inventoried `/home/jonathan/Projects/pi-autoresearch` (HEAD `71976ae`, v2.2.0), separating portable domain logic from Pi host hooks and confirming zero external runtime dependencies beyond Node.js built-ins, `git`, and `bash`.
- [x] (2026-12-03 00:47Z) Audited Mjolnir's skill sync limits (1,024 files, 1 MiB/file, 4 MiB archive), auto-resume/goal behavior, and cross-harness hook capabilities across Claude Code, Codex, and Antigravity.
- [x] (2026-12-03 00:56Z) Created `BrokkAi/mjolnir#1727` documenting the deferred Mjolnir cross-harness hook/extension layer investigation.
- [x] (2026-12-03 00:57Z) Extracted exact parameter schemas, `.auto/config.json` semantics, `METRIC`/`TIMING` parsers, MAD confidence math, scalar/geomean/Pareto decision rules, git attempt/exclude behavior, and test portability map from `pi-autoresearch`.
- [x] (2026-12-03 00:59Z) Authored initial ExecPlan and sent to MJ Advisor for pre-implementation review.
- [x] (2026-12-03 01:11Z) Received MJ Advisor review and user decisions on A1 (git-excluded `.auto/` only, document suspend/move caveat), A2 (untracked-file preflight at `init` + `doctor` skill-in-worktree warning), A3 (drop legacy `autoresearch.*` globs/layout), and F (drop `install.sh` in favor of `README.md` instructions).
- [x] (2026-12-03 01:21Z) Received MJ Advisor second-pass review and folded all 4 structural fixes (pending recovery tree comparison & end-invocation semantics, detached `_supervise` + stdout/stderr `EPIPE` handlers + pgid reporting, Git CAS lock via `refs/worktree/autoresearch/lock` + `LC_ALL=C TZ=UTC`, segment-scoped frontier pruning + attached-HEAD detach) and polish items into this ExecPlan.
- [x] (2026-12-03 01:41Z) Milestone 1 complete: initialized `/home/jonathan/Projects/autoresearch-skill`, ported all 11 pure library modules (`paths`, `timing`, `metrics`, `pareto`, `jsonl`, `projection`, `confidence`, `config`, `hooks`, `tips`, `compaction`) and 3 systems modules (`git`, `lock`, `supervisor`) with 65/65 unit tests green (including Codex-sandbox `ppid` watchdog + `fs.createWriteStream` fd 1/2 fix and `/proc/self/stat` PID-namespace check).
- [x] (2026-12-03 01:52Z) Milestone 2 complete: implemented `skills/autoresearch/scripts/lib/runner.mjs`, `skills/autoresearch/scripts/autoresearch.mjs`, and core `tests/cli.test.mjs`, fixing three integration edge cases (`git.mjs` ignored-`.auto` pathspec, `jsonl.mjs` objective `weight`/`minDeltaPercent` preservation, `paths.mjs` root `'/'` discovery boundary).
- [x] (2026-12-03 01:28Z) Milestone 3 complete: ported `skills/autoresearch/scripts/finalize.sh` (`.auto/`-only exclusions and safe argv JSON parsing), `tests/finalize_test.sh` (20/20 passing), `skills/autoresearch/SKILL.md` (57 lines), `skills/autoresearch/references/{finalize.md,hooks.md}`, `skills/autoresearch/references/hook-examples/`, and `README.md`.
- [x] (2026-12-03 02:17Z) Milestone 4 complete: added 38-case real-subprocess hardening & upstream-parity suite (`tests/cli-hardening.test.mjs`), fixed 3 additional defects (`hooks.mjs` torn-line JSONL append & `baseline_metric` snapshot, `runner.mjs` revisit labels & malformed string revisit annotations), verified full `npm test` (119/119 Node tests + 20/20 finalizer cases = 139/139 passing) and sync-budget audit (30 files, 256 KiB, zero Pi/TypeBox references).


## Surprises & Discoveries

- Observation: `pi-autoresearch` has zero external runtime dependencies—no SQLite and no runtime npm packages—outside Pi's own peer dependencies (`@earendil-works/pi-*` and `typebox`).
  Evidence: `/home/jonathan/Projects/pi-autoresearch/package.json` declares no `dependencies` field; every portable module uses only Node built-ins, `git`, and `bash`.

- Observation: Mjolnir's skill sync copies arbitrary files inside `skills/<name>/` up to 1,024 files, 1 MiB/file, 64 MiB uncompressed, and 4 MiB archive, strips executable bits during sync, and relocates the skill's absolute path on Move (`mj-core/src/skills/mod.rs:131-152,641-650`).
  Evidence: Invoking `node <skill-dir>/scripts/autoresearch.mjs` avoids `+x` and `PATH` dependencies, `.auto/prompt.md` must never hardcode an absolute CLI path, and `references/hooks.md` must explicitly instruct `chmod +x` after copying any script from `references/hook-examples/`.

- Observation: Upstream's exclude glob `**/autoresearch.*` matches real source files (such as `scripts/autoresearch.mjs`), silently skipping them on keep and failing to revert them on discard.
  Evidence: Reproduced by MJ Advisor in a scratch repository: a modified `scripts/autoresearch.mjs` was neither committed on keep nor reverted on discard.

- Observation: Upstream's `git add -A -- .` and `git clean -fd` act on every untracked non-ignored file in the worktree, including project-local skill installs (e.g., `.claude/skills/autoresearch/SKILL.md`), untracked `AGENTS.md`, or scratch notes.
  Evidence: Reproduced by MJ Advisor: keep staged an untracked `.claude/skills/autoresearch/SKILL.md` and discard deleted it.

- Observation: A harness killing a foreground CLI subprocess typically sends a process-group `SIGKILL` and closes stdout/stderr pipes simultaneously. If `_supervise` is not itself detached, it dies alongside the CLI and leaves the benchmark orphaned; and if `_supervise` lacks `error` handlers on `process.stdout`/`process.stderr`, a dead pipe causes an uncaught `EPIPE` exit during the `SIGTERM` grace window before `SIGKILL` escalation runs.
  Evidence: Reproduced by MJ Advisor with a stand-in supervisor under continuous output: without stdout `error` handling it exited with code 1 before escalation; with `error` handling it escalated cleanly.

- Observation: A rename-before-`O_EXCL` stale-lock reclaim still allows two holders if P1 renames and creates a fresh lock before P2 executes `rename` (P2 then renames P1's live lock away). By contrast, Git's `update-ref` compare-and-swap on `refs/worktree/autoresearch/lock` is atomic per worktree: acquiring from 40 zeros, stealing from the exact stale OID, and releasing against our own OID all fail cleanly on contention.
  Evidence: Verified by MJ Advisor in a scratch repo with linked worktrees.

- Observation: Mjolnir's suspend/resume and cross-target Move preserve Git branches, tags, and notes only; they drop gitignored/excluded files (including `.auto/` excluded via `.git/info/exclude`), `.git/info/exclude` itself, and `refs/autoresearch/*` (`mj-checkpoint/src/snapshot.rs:725-760,2022-2052,2687-2704`, `checkpoint/capture.rs:1021-1047`).
  Evidence: Verified by MJ Advisor. Per user decision, we keep `autoresearch-skill` strictly standalone (no hidden Mjolnir-oriented checkpoint branch), re-ensure `.git/info/exclude` on every `run`, and document the limitation plainly in `SKILL.md` and `README.md`.

- Observation: Inside Codex's Linux seccomp sandbox, Node/libuv's `uv_guess_handle()` fails to classify `AF_UNIX` socketpairs created by `child_process.spawn`, causing `process.stdin` in a spawned child Node process to emit premature `end`/`close` (~3 ms after start) and `process.stdout`/`process.stderr` to degrade to dummy `Writable` streams that silently drop all bytes. In addition, Codex's sandbox runs inside a PID namespace with host `/proc` mounted, so `/proc/<pid>/stat` can reflect a different namespace's process.
  Evidence: Observed and isolated in `tests/supervisor.test.mjs` inside Codex's sandbox. Resolved by replacing the stdin-EOF watchdog with POSIX `process.ppid !== expectedParentPid` reparenting detection (50 ms interval) plus direct `SIGTERM` to `_supervise` for intentional abort/timeout, falling back to `fs.createWriteStream(null, { fd: 1|2, autoClose: false })` whenever `process.stdout`/`process.stderr` is a dummy `Writable`, and validating `/proc/self/stat` field 1 against `process.pid` in `lock.mjs` before trusting `/proc/<pid>/stat`.

- Observation: Git's `add -A` treats negative literal pathspecs without wildcard metacharacters (`:(exclude,top).auto`) as explicit ignored files and fails with exit 1 (`The following paths are ignored by one of your .gitignore files: .auto`) whenever `.auto/` is listed in `.git/info/exclude`.
  Evidence: Reproduced during Milestone 2 integration (`tests/cli.test.mjs`). Resolved by bracket-quoting the `.` of `.auto` (`:(exclude,top,glob)[.]auto` and `:(exclude,top,glob)[.]auto/**`, or `sub/[.]auto` for subdirectory sessions), which triggers Git's wildcard check without sacrificing root anchoring or excluding real code.


## Decision Log

- Decision: Package everything into a single self-contained Agent Skill at `skills/autoresearch/` rather than three separate skills.
  Rationale: One symlink or copy installs the full workflow cleanly across harnesses and Mjolnir's skill sync without cross-skill path fragility; finalize and hooks load on demand from `references/`.
  Date/Author: 2026-12-03 / user + coordinator.

- Decision: Drop the browser dashboard, Pi TUI/shortcuts, custom auto-resume daemon, Mjolnir hook-layer changes, and repo-root `install.sh`.
  Rationale: User declined the dashboard, opted to rely on `/goal`-capable harnesses for continuous looping (with Mjolnir handling failure/quota/restart retries and `BrokkAi/mjolnir#1727` tracking future hooks), and preferred two plain `ln -s` / `cp -r` lines in `README.md` over a multi-flag `install.sh`.
  Date/Author: 2026-12-03 / user + MJ Advisor.

- Decision: Keep `.auto/` git-excluded only (no hidden checkpoint branch) and document that git-only snapshotting (such as Mjolnir suspend or cross-target Move) drops `.auto/` and `refs/autoresearch/*`.
  Rationale: User wants `autoresearch-skill` to remain a pure, standalone skill without leaking Mjolnir-specific persistence mechanisms into Git branch topology. Kept commits and Pareto frontier branches still survive; `.git/info/exclude` is re-ensured before pending recovery on every `run`.
  Date/Author: 2026-12-03 / user.

- Decision: Drop legacy flat `autoresearch.*` layout and exclude globs completely; support `.auto/` only, anchored to the session root relative to the Git worktree top-level, with strictly one session per Git worktree.
  Rationale: A brand-new standalone skill has no legacy flat sessions, `**/autoresearch.*` breaks repositories containing real source files with that prefix, and whole-worktree staging (`:/`) plus `HEAD` ownership inherently scope one active session per worktree (use `git worktree add` for parallel sessions). `finalize.sh` and `finalize_test.sh` are updated to match `.auto/`-only exclusions.
  Date/Author: 2026-12-03 / user + MJ Advisor.

- Decision: Require a born `HEAD` (at least one commit) and clean untracked files at `init` (refusing with exit code `5` and exact remedies, with `--adopt-untracked` override), and warn in `doctor` if the skill directory sits unignored inside the worktree.
  Rationale: Requiring a born `HEAD` eliminates every null-`headBefore` branch; untracked-file preflight prevents `keep`/`discard` from staging or deleting pre-existing repo-local skill installs, `AGENTS.md`, or scratch notes.
  Date/Author: 2026-12-03 / user + MJ Advisor.

- Decision: Use Git compare-and-swap on per-worktree `refs/worktree/autoresearch/lock` for locking inside Git (with `LC_ALL=C TZ=UTC` start-time tokens and `/proc/self/stat` PID-namespace guard), and non-auto-reclaimed `.auto/.run.lock` outside Git; document that non-git mode supports benchmarking/logging/hooks only (no commits or automatic discard reverts).
  Rationale: Git `update-ref` CAS makes stale-lock stealing and release race-free across concurrent processes and naturally isolates linked worktrees without separate lockfiles. Outside Git, refusing auto-reclaim with an explicit unlock instruction avoids rename-reclaim races while keeping behavior transparent.
  Date/Author: 2026-12-03 / coordinator + MJ Advisor.

- Decision: Use a detached `_supervise` process-group supervisor spawned with launch parameters on argv (`--parent-pid`, `--cwd`, `--shell-cmd`/`--bash-file`), spawning a detached `bash` child, watching parent death via `process.ppid !== expectedParentPid` reparenting (with `SIGTERM` to `_supervise` for intentional abort/timeout), falling back to `fs.createWriteStream` on fd 1/2 when `process.stdout`/`stderr` is a dummy `Writable`, attaching `error` handlers to stdout/stderr, reporting child `pgid` on `fd 3` immediately at spawn, and terminating lingering descendants after leader `exit` + drain window.
  Rationale: Guarantees zero orphaned benchmark processes even under process-group `SIGKILL` of the CLI while the benchmark outputs continuously, avoids Codex seccomp socketpair failures on `fd 0`/`fd 1`/`fd 2`, avoids env var leakage into benchmarks, and prevents background grandchildren holding stdout from hanging `run` until timeout.
  Date/Author: 2026-12-03 / coordinator + MJ Advisor.

- Decision: Use write-ahead `.auto/pending.json` with tree-hash comparison on recovery, end the invocation after recovering a pending run (printing the recovered outcome and exiting `0`), defer `SIGINT`/`SIGTERM`/`SIGHUP` through the commit/revert transaction window, stage keeps in the real index (and copy the real index to a temp path for attempts), detach `HEAD` via plumbing `update-ref --no-deref` when attached under the frontier prefix before keeping, restrict Pareto branch pruning to the current segment, and write `.auto/last-result.txt` before firing hooks (then rewrite with hook output).
  Rationale: Never reverts unsaved post-crash edits, never runs a second experiment under a stale description after crash recovery, avoids rehashing every tracked file on every run, eliminates the post-`update-ref` index reset window on keep, preserves prior segments' Pareto branches, and guarantees `.auto/last-result.txt` survives slow or interrupted hooks.
  Date/Author: 2026-12-03 / coordinator + MJ Advisor.


## Outcomes & Retrospective

All four milestones are complete and validated in `/home/jonathan/Projects/autoresearch-skill`.

What was achieved:
- Created a standalone, zero-dependency, POSIX-first Agent Skill at `/home/jonathan/Projects/autoresearch-skill/skills/autoresearch/` containing `SKILL.md` (57 lines), `scripts/autoresearch.mjs`, 15 clean ES modules under `scripts/lib/`, `scripts/finalize.sh` (`.auto/`-only exclusions and safe `process.argv` JSON parsing), `references/finalize.md`, `references/hooks.md`, and 9 reference hook examples under `references/hook-examples/`.
- Full test validation (`npm test`) passed 139/139 tests with zero failures: 119/119 Node tests across 17 `.test.mjs` files (`baseline` 2, `cli-hardening` 38, `cli` 12, `compaction` 8, `confidence` 2, `config` 1, `experiment-tips` 6, `git` 5, `jsonl-helpers` 10, `lock` 4, `metrics` 2, `pareto` 4, `paths` 2, `projection` 1, `secondary-direction` 4, `supervisor` 5, `timing` 13) plus 20/20 branch-finalization integration tests in `tests/finalize_test.sh`.
- Sync-budget and purity audit passed: `skills/autoresearch/` contains 30 files totaling 256 KiB (far inside Mjolnir's 1,024-file / 4 MiB archive limits), zero `node_modules`, and zero `@earendil-works` or `typebox` references.

Key lessons learned:
- MJ Advisor's pre-implementation review caught critical subprocess failure modes (group `SIGKILL` orphans, pending recovery deleting post-crash edits, rename-reclaim lock races, ignored untracked files, and `**/autoresearch.*` matching real code) before a single line was written.
- Refusing to ignore a "sandbox-only" test failure in Codex uncovered a real Codex-seccomp libuv socketpair defect (`process.stdin` premature EOF and silent dummy-`Writable` stdout/stderr), leading to the much cleaner `process.ppid` reparenting watchdog + `fs.createWriteStream` fallback.
- Splitting core CLI implementation from an independent adversarial hardening pass (`tests/cli-hardening.test.mjs`) uncovered 6 genuine integration bugs (`git add` ignored-`.auto` literal pathspec, `jsonl.mjs` dropping `weight`/`minDeltaPercent`, `paths.mjs` root `'/'` boundary, `hooks.mjs` torn-line JSONL append and `baseline_metric` snapshot omission, and `runner.mjs` revisit label / malformed string revisit handling).

Remaining known limits (by design):
- POSIX-only (Linux/macOS); Windows is rejected clearly by `doctor`.
- Non-git directories support benchmarking, logging, summaries, and hooks without Git commits or automatic discard reverts.
- Git-only snapshotting (such as Mjolnir suspend or cross-target Move) drops git-excluded `.auto/` files and `refs/autoresearch/*`, while kept commits and Pareto frontier branches survive; documented in `SKILL.md` and `README.md`. Cross-harness Mjolnir lifecycle hooks remain tracked separately in `BrokkAi/mjolnir#1727`.


## Context and Orientation

The source repository is `/home/jonathan/Projects/pi-autoresearch` (commit `71976ae`, release v2.2.0, MIT License, Copyright (c) 2026 Tobi Lutke and David Cortés). The target repository `/home/jonathan/Projects/autoresearch-skill` will be initialized on branch `main` as a standalone Git repository.

An autoresearch session supports strictly **one session per Git worktree** (for parallel independent sessions, create separate linked worktrees via `git worktree add`). All non-code session files live under a single git-excluded directory `.auto/` at the session root (either the repository root or a subdirectory inside the worktree, or a plain directory in non-git mode). Non-git mode supports benchmarking, timing, metric parsing, JSONL logging, coaching tips, summaries, and hooks, but performs no Git commits and does **not** automatically revert working files on discard, crash, or failed checks.

Inside `.auto/` live: `.auto/log.jsonl` (sole source of truth: append-only JSONL of config headers and run records), `.auto/prompt.md` (optimization playbook), `.auto/measure.sh` (benchmark script emitting `METRIC name=value` and optional `TIMING start|end name [unix-ms]` lines), `.auto/checks.sh` (optional correctness gate), `.auto/ideas.md` (optional backlog), `.auto/config.json` (optional live configuration overrides), `.auto/hooks/{before,after}.sh` (optional executable iteration hooks), `.auto/last-run.log` (overwriting full benchmark output from byte 0), `.auto/last-checks.log` (overwriting full checks output), `.auto/last-result.txt` (rendered final CLI report for recovery after cut-off or backgrounded runs), and `.auto/pending.json` (ephemeral write-ahead journal present only during the commit/revert window).

Plain-English definitions of domain terms used throughout this plan:

- **Segment**: Calling `init` when runs already exist appends a new `config` record to `.auto/log.jsonl` and increments the segment counter (preserving `session_id`). Baseline, best metric, confidence, `maxIterations`, and Pareto frontier calculations operate on the current segment, while overall lifetime delta compares against the first comparable baseline across segments.
- **Geomean knee vs. full Pareto mode**: Configuring two or more co-equal objectives enables multi-objective mode. In `geomean` mode (default), each candidate is scored by the weighted geometric mean of its per-objective improvement ratios relative to the segment baseline, rejecting candidates where any objective regresses beyond `maxRegressionPercent` or hits zero/non-positive. In `pareto` mode, any non-dominated candidate clearing at least one objective's `min_delta_percent` noise margin (unless `--keep-on-tie` is set) is kept; after each run, `autoresearch/frontier/<session-id>/run-<N>` branches for the current segment are reconciled declaratively from the log (leaving earlier segments' frontier branches untouched).
- **Attempt ref**: On `discard`, `crash`, or `checks_failed` in Git mode, uncommitted code changes (excluding `.auto/`) are snapshotted via Git plumbing under `refs/autoresearch/<session-id>/attempts/<run>` without moving `HEAD`. Only after the attempt commit is verified saved (or the working tree is verified clean) is the working tree reverted to `HEAD`. The full 40-char attempt SHA is stored in `entry.asi.attempt_commit` and printed as `git cherry-pick -n <sha>`.
- **Write-ahead pending journal**: Before `run` mutates `HEAD` or reverts files, it atomically writes `.auto/pending.json` (`fsync` + `rename`) recording the intended action (`keep` or `non_keep`), `head_before`, `commit_sha` or `attempt_sha`, and the full run entry. If the CLI is killed (`SIGKILL`) mid-transaction, the next invocation reconciles `.auto/pending.json` under the worktree lock without losing post-crash edits, prints the recovered result, and exits cleanly.

Complete mapping of Pi in-memory runtime fields to their stateless CLI sources:

- `state.name`, `metricName`, `metricUnit`, `bestDirection`, `objectives`, `currentSegment`, `results`, `secondaryMetrics`: reconstructed on every invocation from `.auto/log.jsonl`.
- `state.sessionId`: generated once on first `init` (`crypto.randomBytes(4).toString("hex")`) and written into every `config` entry in `.auto/log.jsonl` (preserved across re-init segments).
- `state.initialHeads`: every `config` entry records `initial_head` (full 40-char `HEAD` SHA at `init` time) so `HEAD` ownership checks know every valid starting commit in addition to every kept run's `commit`.
- `state.bestMetric` and `state.confidence`: recomputed from the current segment's reconstructed runs.
- `state.maxExperiments`, `selectionStrategy`, `maxRegressionPercent`, `experimentTimeGoalSeconds`, `compactEvery`, `timeoutSeconds`, `checksTimeoutSeconds`, `objectiveWeights`, `objectiveDirections`: read live from `.auto/config.json`.
- `runtime.iterationStartedAt`: reconstructed from `lastRunInCurrentSegment?.timestamp ?? currentSegmentConfig?.timestamp ?? runStartedAtMs` (stored via `timestamp: Date.now()` on every `config` and run entry in `.auto/log.jsonl`).
- `runtime.benchmark` (in-flight run state): stored in the lock blob (`refs/worktree/autoresearch/lock` in Git mode, `.auto/.run.lock` outside Git) and displayed by `autoresearch status`.
- Dropped Pi-only fields: `overlayTui`, `loop` phase/resume counters, `abortRequested`, `compactAtPercent`, `compactAtTokens`, `dashboardServer`, and `workingDir` config indirection (replaced by `--cwd` plus walk-up discovery).


## Plan of Work

The implementation is divided into four independently verifiable milestones.

### Milestone 1: Repository Scaffold and Portable Core Library (`scripts/lib/`)

Initialize `/home/jonathan/Projects/autoresearch-skill` with `git init -b main`, `.gitignore` (ignoring `.auto/`, `*.log`, `node_modules/`), `LICENSE` (preserving the exact MIT license text and `Copyright (c) 2026 Tobi Lutke, David Cortés` from `/home/jonathan/Projects/pi-autoresearch/LICENSE`), and `package.json` (`"type": "module"`, `"engines": { "node": ">=20" }`, zero `dependencies`, `"scripts": { "test": "node --test tests/*.test.mjs && bash tests/finalize_test.sh" }`).

Implement the zero-dependency ES modules under `skills/autoresearch/scripts/lib/`:

- `paths.mjs`: `.auto/`-only session paths (`AUTO_DIR = ".auto"`, `sessionFilePath(sessionRoot, kind)` for `log`, `prompt`, `ideas`, `checks`, `measure`, `config`, `pending`, `lastRunLog`, `lastChecksLog`, `lastResult`; `hookScriptPath(sessionRoot, stage)` for `before`/`after`; `ensureParentDir`; `discoverSessionRoot(startDir, boundaryRoot)` walking upward from `startDir` up to `boundaryRoot` to find `.auto/log.jsonl` or `.auto/`). Zero legacy `autoresearch.*` fallback.
- `timing.mjs`: Direct port of `timing.ts` (`TimingCollector`, `summarizeTiming`, `formatDuration`, `timingSummary`, `parseTiming`, reserved names `experiment_run`/`run_experiment`/`checks`/`agent/other`).
- `metrics.mjs`: Streaming line-by-line `MetricCollector` (using `node:string_decoder` with 4,096-char pending line handling, matching `^METRIC\s+([\w.µ]+)=(\S+)\s*$`, accepting finite `Number(value)`, rejecting `__proto__`/`constructor`/`prototype`, later occurrence overwriting earlier) so early metrics printed before megabytes of output are never dropped, plus `isAutoresearchShCommand` (accepting only `.auto/measure.sh` with optional leading `NAME=val` assignments, `env`/`time`/`nice`/`nohup` wrappers, and `bash`/`sh`/`source` invocations; rejecting chained commands).
- `pareto.mjs`: Direct port of `pareto.ts` (`frontierBranchPrefix(sessionId)` = `autoresearch/frontier/<sessionId>/`, `frontierBranchName(sessionId, runNumber)` = `autoresearch/frontier/<sessionId>/run-<N>`, `computeParetoFrontier`, `evaluateGeoMeanKnee`, `findCrossoverPair`, `buildParetoCandidates`), preserving geomean zero/cliff rejection (`pareto.test.mjs:193`) and Pareto `minDeltaPercent` ε-dominance.
- `jsonl.mjs`: Port of `jsonl.ts` plus durable atomic writers. `parseJsonlEntry` and `reconstructFromJsonl` handle config headers (`session_id`, `initial_head`, `timestamp`, `name`, `metricName`, `metricUnit`, `bestDirection`, `objectives`) and run records, cleanly ignoring unknown non-run/non-config record types and malformed lines. `appendJsonlLine(filePath, obj)` checks whether an existing non-empty file lacks a trailing `\n` (writing a leading `\n` first if torn), appends JSON + `\n`, and calls `fs.fsyncSync(fd)` before closing. `writeFileAtomic(filePath, content)` writes a unique sibling temp file, calls `fs.fsyncSync(fd)`, closes it, and renames atomically. `appendPrevLearningToLog(sessionRoot, runNumber, learning)` rewrites via `writeFileAtomic`.
- `projection.mjs`: Port of `projection.ts` plus `isBetter`, `resolveSecondaryDirection`, `currentResults`, `findBaselineMetric`, `findBaselineSecondary`, and `firstComparableBaseline`.
- `confidence.mjs`: Port of `computeConfidence` from `index.ts:536-580` (marginal gain over previous best divided by `min(MAD, median(nonzero adjacent deltas))` across current-segment positive keep/discard runs, requiring >= 3 runs).
- `config.mjs`: `.auto/config.json` reader, validator, atomic patcher (`writeConfigPatch`), `readExperimentTimeGoalSeconds` (default 300), `readTimeouts` (`timeoutSeconds` default 600, `checksTimeoutSeconds` default 300), and `refreshConfigLimits` supporting `maxIterations`, `compactEvery`, `experimentTimeGoalSeconds`, `timeoutSeconds`, `checksTimeoutSeconds`, `selectionStrategy`, `objectiveWeights`, `objectiveDirections`, and `maxRegressionPercent`. Drops `workingDir` (warning if found in an existing config) and ignores Pi-only `compactAtPercent`/`compactAtTokens`.
- `hooks.mjs`: Port of `hooks.ts` (30 s hard timeout with detached process-group `SIGTERM` → 2 s → `SIGKILL`, 8 KiB stdout cap, executable-bit check) plus `child.stdin.on("error", () => {})` before `child.stdin.end(payload)` to prevent `EPIPE` crashes when a hook exits without reading stdin.
- `tips.mjs`: Direct port of `tips.ts`, updating Pi-only hints to CLI commands (`autoresearch config`) and preserving all revisit-reminder and `maxIterations` suppression rules.
- `compaction.mjs`: Direct port of `compaction.ts` (`buildDeterministicSummary(sessionRoot, { maxRuns = 50 })`), reading `.auto/log.jsonl`, `.auto/prompt.md`, and `.auto/ideas.md`, computing lifetime deltas across segments, kept milestones, open ideas, recent runs, timings, and learnings.
- `lock.mjs`: Per-worktree CAS lock manager:
  - In Git mode: stores the holder JSON (`{ pid, startTimeToken, nonce, sessionId, sessionRoot, description, command, startedAt, logPath }`) as a Git blob via `git hash-object -w --stdin` referenced by per-worktree `refs/worktree/autoresearch/lock`. Acquires with `git update-ref -m "autoresearch lock" refs/worktree/autoresearch/lock <mineOid> 0000000000000000000000000000000000000000`; updates in-flight metadata with CAS `update-ref ... <newOid> <mineOid>`; steals a provably stale holder with CAS `update-ref -m "autoresearch lock steal" refs/worktree/autoresearch/lock <mineOid> <staleOid>`; releases with CAS `git update-ref -d -m "autoresearch unlock" refs/worktree/autoresearch/lock <mineOid>`.
  - Start-time token: on Linux, read field 22 (`starttime`) from `/proc/<pid>/stat` (parsed after the last `)` in comm); on macOS/other POSIX, run `ps -o lstart= -p <pid>` with `LC_ALL=C TZ=UTC` in both writer and checker. Alive check treats `EPERM` from `process.kill(pid, 0)` as alive; treats `ESRCH` or a mismatched non-empty start-time token as stale.
  - Outside Git (non-git mode): uses `O_CREAT | O_EXCL` (`"wx"`) on `.auto/.run.lock` and does **not** auto-reclaim; if already present, inspects the holder and exits `4` reporting the holder's PID/timestamp and the exact manual unlock step (`rm <path>`).
  - Exports `acquireLock`, `updateLock`, `releaseLock`, and `inspectLock` (read-only lookup for `status`).
- `git.mjs`: Git plumbing and worktree operations, all invoked with `GIT_TERMINAL_PROMPT=0` and **no artificial 10 s timeout** (draining stdout/stderr concurrently):
  - `getGitContext(dir)`: returns `{ inRepo, repoRoot, gitDir, excludePath }` via `git rev-parse --show-toplevel`, `--absolute-git-dir`, and `--git-path info/exclude`.
  - `ensureAutoGitExcluded(gitCtx, sessionRoot)`: computes root-anchored `/<relAuto>/` (e.g., `/.auto/` or `/sub/.auto/`), checks if already in `gitCtx.excludePath`, and appends cleanly.
  - `checkCommitterIdentity(repoRoot)`: runs `git var GIT_COMMITTER_IDENT`, returning `{ ok, ident, error }`.
  - `listUntrackedFiles(repoRoot, sessionRoot)`: runs `git status --porcelain=v1 -z --untracked-files=all`, filters out paths under `<relAuto>/`, and returns repo-relative untracked paths.
  - `isPathInsideWorktreeAndUnignored(repoRoot, targetPath)`: checks whether `targetPath` is inside `repoRoot` and not ignored (`git check-ignore -q`), used by `doctor`.
  - `getHeadSha(repoRoot)` (full 40-char SHA or `null` on unborn `HEAD`), `getSymbolicHeadRef(repoRoot)` (returns branch ref name or `null` if detached), `getTreeSha(repoRoot, rev)` (`git rev-parse <rev>^{tree}`), `commitExists(repoRoot, sha)` (`git cat-file -e <sha>^{commit}`).
  - `detachIfOnFrontierBranch(repoRoot, sessionId)`: if `HEAD` is symbolically attached under `refs/heads/autoresearch/frontier/<sessionId>/`, detaches `HEAD` (`git checkout --detach HEAD`) before a keep commit so frontier branches move strictly through the reconciler.
  - `buildCurrentCodeTree(repoRoot, sessionRoot, gitDir)`: copies the real index (`path.join(gitDir, "index")`) to a temp `GIT_INDEX_FILE` (falling back to `git read-tree HEAD` only if no index exists), runs `git add -A -- :/ :(exclude,top)<relAuto> :(exclude,top)<relAuto>/**`, and runs `git write-tree`, returning `{ ok: true, treeSha }` (or `{ ok: false, message }`) while removing the temp index in `finally`. Used by both `saveAttemptPlumbing`, recovery tree comparison, and recovery-ref snapshots so tracked files are never needlessly rehashed.
  - `prepareKeepCommit(repoRoot, sessionRoot, headBefore, commitMessage)`: stages code directly in the **real index** via `git add -A -- :/ :(exclude,top)<relAuto> :(exclude,top)<relAuto>/**`, checks `git diff --cached --quiet` (returning `{ kind: "clean", sha: headBefore }` if no code changed), otherwise runs `git write-tree` and `git commit-tree <tree> -p <headBefore> -m <commitMessage>`, returning `{ kind: "prepared", sha: full40CharSha }` BEFORE updating `HEAD`. On any failure before `HEAD` moves, resets the index back to `HEAD` (`git reset --mixed -q HEAD`) so the working tree stays untouched and index stays clean, returning `{ kind: "error", message }`.
  - `finalizeKeepCommitRef(repoRoot, headBefore, newSha, reflogMessage)`: runs CAS `git update-ref -m <reflogMessage> HEAD <newSha> <headBefore>`. Because the real index already holds the exact committed tree, no post-`update-ref` reset is needed on the normal path (during crash recovery roll-forward, `git reset --mixed -q HEAD` re-syncs the index).
  - `saveAttemptPlumbing(repoRoot, sessionRoot, gitDir, sessionId, runNumber, status, headBefore)` and `saveRecoveryRef(repoRoot, sessionRoot, gitDir, sessionId, runNumber, headBefore)`: copy the real index to a temp `GIT_INDEX_FILE`, stage code excluding `<relAuto>`, check `git diff --cached --quiet` (returning `{ kind: "clean" }` if unchanged), otherwise `write-tree`, `commit-tree -p <headBefore>`, and `update-ref -m "autoresearch #<run> <status>" <ref> <sha>`, returning `{ kind: "saved", sha: full40CharSha, treeSha }` or `{ kind: "error", message }`. Never conflates `"clean"` with `"error"`.
  - `discardUncommittedCode(repoRoot, sessionRoot)`: runs `git reset -q HEAD -- :/ <excludes>`, `git checkout -- :/ <excludes>`, and `git clean -fdq -e /<relAuto> -e /<relAuto>/**` from `repoRoot`.
  - `reconcileFrontierBranches(repoRoot, sessionId, currentSegmentRunNumbers, liveFrontierRuns, currentHeadSha)`: creates/updates `autoresearch/frontier/<sessionId>/run-<R>` (passing `-m` reflog message) for every `{ run, commit }` in `liveFrontierRuns`, and deletes ONLY existing `autoresearch/frontier/<sessionId>/run-<M>` branches where `M` is in `currentSegmentRunNumbers` and not in `liveFrontierRuns` (preserving previous segments' frontier branches!). Checks exit codes on every branch mutation and detaches `HEAD` if a branch being deleted is somehow checked out.
- `supervisor.mjs`: Detached orphan-free process supervisor (implemented in Milestone 1 so it has dedicated unit tests in `tests/supervisor.test.mjs`, wired to hidden `_supervise` entrypoint in `autoresearch.mjs`):
  - Parent spawns `node <scriptPath> _supervise --cwd <dir> [--shell-cmd <cmd> | --bash-file <path>]` with **`detached: true`** and `stdio: ["pipe", "pipe", "pipe", "pipe"]` (`fd 3` JSON control pipe). Launch spec is passed strictly via argv, never environment variables.
  - Inside `_supervise`: immediately installs no-op `error` handlers on `process.stdout` and `process.stderr`; spawns `bash` with `detached: true` and `stdio: ["ignore", "pipe", "pipe"]`; immediately writes `{"type":"started","pgid":<child.pid>}\n` on `fd 3`; forwards `child.stdout`/`child.stderr` while not tearing down; on stdin `end`/`close` (parent `SIGKILL` or intentional cancel) or `SIGTERM`/`SIGINT`/`SIGHUP`, sets `tearingDown = true`, stops forwarding to stdout/stderr, sends `SIGTERM` to `-child.pid`, waits up to 2,000 ms for `child` exit, then sends `SIGKILL` to `-child.pid`; on `child` `exit` event (not `close`), waits 250 ms for pipe drain and then kills any remaining `-child.pid` descendants (`SIGTERM` → 500 ms → `SIGKILL`); writes `{"type":"exited","exitCode":...,"signal":...,"exitedAt":...}\n` to `fd 3` and exits.
  - On the CLI side, records `pgid` from the `"started"` line on `fd 3`. If `_supervise` ever exits without an `"exited"` line, the CLI kills `-pgid` (`SIGTERM` → 2 s → `SIGKILL`) and returns `{ supervisorFailed: true }` so `run` exits `1` without logging or reverting.

Port pure unit tests (`paths`, `timing`, `pareto` pure cases, `jsonl-helpers`, `projection`, `compaction`, `baseline`, `experiment-tips`, `secondary-direction`) plus new unit tests (`metrics.test.mjs`, `confidence.test.mjs`, `config.test.mjs`, `lock.test.mjs`, `git.test.mjs`, `supervisor.test.mjs`). At the end of Milestone 1, `node --test tests/*.test.mjs` passes with zero failures.

### Milestone 2: Crash-Safe `run` Engine and CLI (`runner.mjs` and `autoresearch.mjs`)

Implement `skills/autoresearch/scripts/lib/runner.mjs` and `skills/autoresearch/scripts/autoresearch.mjs` with subcommands `init`, `run`, `status`, `summary`, `config`, `doctor`, and hidden `_supervise`.

#### Ordered, crash-safe `run` sequence (`runner.mjs`)

Every invocation of `run` executes strictly in this 12-step order:

1. **Parse inputs**: Accept CLI flags (`--description`/`-d`, `--hypothesis`, `--prev-learning`, `--command`, `--timeout`, `--checks-timeout`, `--keep-on-tie`, `--revisits-run`, `--asi`, `--cwd`, `--input <path>`, `--stdin`) with explicit flags overriding JSON input. Reject invalid arguments with exit code `2`.
2. **Discover session root & Git context**: Walk up from `--cwd` (default `process.cwd()`) up to `repoRoot` (or filesystem root outside Git) to locate `.auto/log.jsonl`. If not found, exit `5` ("No autoresearch session found; run `autoresearch init` first").
3. **Acquire worktree lock** (`refs/worktree/autoresearch/lock` in Git mode, `.auto/.run.lock` outside Git; exit `4` on live lock contention). From here through step 12, all exit paths release the lock in `finally`.
4. **Ensure `.auto/` exclude first** (before pending recovery): In Git mode, call `ensureAutoGitExcluded(gitCtx, sessionRoot)`.
5. **Reconcile `.auto/pending.json` if present** (and **end the invocation** after recovery—never fall through to benchmark a new run on top of a recovered crash!):
   - Read `.auto/log.jsonl` and check if `pending.run` is already present with matching timestamp.
   - **If `pending.action === "keep"`**:
     - Already in log: reconcile current-segment Pareto branches if Pareto mode, delete `pending.json`, write/print recovery notice, exit `0`.
     - Not in log, in Git mode: check current `HEAD`:
       - If `HEAD === pending.commit_sha`: run `git reset --mixed -q HEAD` (re-sync index), append `pending.entry` to `.auto/log.jsonl`, reconcile current-segment Pareto branches, write recovery summary to `.auto/last-result.txt`, delete `pending.json`, print recovery notice, exit `0`.
       - If `HEAD === pending.head_before` and `pending.commit_sha` exists (`commitExists`): roll forward via `finalizeKeepCommitRef(repoRoot, pending.head_before, pending.commit_sha, reflogMsg)` + `git reset --mixed -q HEAD`, append `pending.entry`, reconcile current-segment Pareto branches, write recovery summary to `.auto/last-result.txt`, delete `pending.json`, print recovery notice, exit `0`.
       - Otherwise (`HEAD` is neither `head_before` nor `commit_sha`, or `commit_sha` is missing): leave `pending.json` intact (or print exact state) and exit `5` with recovery guidance.
     - Not in log, non-git mode: append `pending.entry`, write `.auto/last-result.txt`, delete `pending.json`, print recovery notice, exit `0`.
   - **If `pending.action === "non_keep"`**:
     - Already in log: because discard always runs BEFORE log append, the revert already completed; any dirty files now are post-crash edits and MUST NOT be reverted. Delete `pending.json`, print recovery notice noting run `#<pending.run>` was already logged, exit `0`.
     - Not in log, non-git mode (or `pending.attempt_sha === "clean"`): never discard; append `pending.entry`, write `.auto/last-result.txt`, delete `pending.json`, print recovery notice, exit `0`.
     - Not in log, Git mode with a saved `pending.attempt_sha`: verify `commitExists(repoRoot, pending.attempt_sha)` (if missing, exit `5` without reverting!). Ensure `refs/autoresearch/<session-id>/attempts/<run>` points to `pending.attempt_sha`. Build `currentTree = buildCurrentCodeTree(...)` and compare against `headTree = getTreeSha(repoRoot, "HEAD")` and `attemptTree = getTreeSha(repoRoot, pending.attempt_sha)`:
       - `currentTree === headTree`: already reverted; append `pending.entry`, write `.auto/last-result.txt`, delete `pending.json`, print recovery notice, exit `0`.
       - `currentTree === attemptTree`: safe to revert because exact tree is saved at `attempt_sha`; run `discardUncommittedCode`, append `pending.entry`, write `.auto/last-result.txt`, delete `pending.json`, print recovery notice with `git cherry-pick -n <attempt_sha>`, exit `0`.
       - Anything else (post-crash edits exist!): first call `saveRecoveryRef(...)` to snapshot current tree under `refs/autoresearch/<session-id>/recovery/<run>-<ts>` (exit `1` without reverting if that fails!), then run `discardUncommittedCode`, append `pending.entry`, write `.auto/last-result.txt`, delete `pending.json`, and print BOTH restore commands (`git cherry-pick -n <attempt_sha>` and `git cherry-pick -n <recovery_sha>`), exit `0`.
6. **Verify `HEAD` ownership, load live config, enforce `maxIterations` & command guardrail**:
   - In Git mode, verify `HEAD` (full 40-char SHA) is a commit known to `.auto/log.jsonl` (any config `initial_head` or any `keep` run `commit`). If not, exit `5` showing unexpected `HEAD`, last kept SHA, and exact remedies (`git reset --soft <last-kept>` or `autoresearch init`).
   - Apply `refreshConfigLimits`. If `maxIterations` is reached in the current segment, print `🛑 Maximum experiments reached`, write `.auto/last-result.txt`, and exit `0`.
   - Resolve benchmark command (default `./.auto/measure.sh` if present; enforce `isAutoresearchShCommand` when `.auto/measure.sh` exists, exiting `2` on violation).
   - Update lock metadata (`description`, `command`, `startedAt`, `logPath: ".auto/last-run.log"`) via CAS so `status` shows the live in-flight run.
7. **Run benchmark via `supervisor.mjs`**:
   - Stream stdout/stderr concurrently into `.auto/last-run.log`, `TimingCollector`, `MetricCollector`, and rolling tail (10 lines / 4 KiB inline).
   - On `SIGINT`/`SIGTERM`/`SIGHUP`: close supervisor stdin, wait for teardown, log nothing, revert nothing, touch no `prev_learning`, exit `129`/`130`/`143`. On `supervisorFailed`: exit `1` without logging or reverting.
8. **Run `.auto/checks.sh` via `supervisor.mjs`** (only when benchmark exited `0`, did not time out, and `.auto/checks.sh` exists):
   - Stream into `.auto/last-checks.log`; identical signal and `supervisorFailed` handling.
9. **Validate `METRIC` output** (only when benchmark exited `0`, did not time out, and checks passed or absent):
   - Require primary metric (scalar) or every active objective (multi-objective), with every `higher`-is-better objective `> 0`. On violation, print format error without logging or mutating Git and exit `3`.
10. **Decide outcome and defer signals for atomic commit/revert window**:
    - Install deferred signal handlers (`SIGINT`/`SIGTERM`/`SIGHUP` set `deferredSignal` instead of aborting mid-transaction) until `.auto/pending.json` is deleted at the end of step 11.
    - Classify `crash`, `checks_failed`, `keep`, or `discard` (scalar, geomean knee, or full Pareto).
    - Compute full-loop timing (`iterationStartedAt = lastRunInCurrentSegment?.timestamp ?? currentSegmentConfig?.timestamp ?? runStartedAtMs`) and MAD marginal confidence (`computeConfidence`).
    - Apply `--prev-learning` atomically to the prior run in `.auto/log.jsonl`.
11. **Write-ahead commit or save+revert transaction**:
    - If `status === "keep"`:
      - In Git mode: call `detachIfOnFrontierBranch(repoRoot, sessionId)` so `HEAD` never advances a frontier branch; call `prepareKeepCommit(...)`. If `{ kind: "error" }`, exit `1` without logging (tree untouched, index reset). Set `entry.commit = result.sha`.
      - Atomically write `.auto/pending.json` (`action: "keep"`, `head_before`, `commit_sha: entry.commit`, `entry`).
      - In Git mode (if `result.kind === "prepared"`): call `finalizeKeepCommitRef(repoRoot, headBefore, result.sha, "autoresearch #<run>: <desc>")`. If this fails, delete `pending.json` if `HEAD === headBefore`, reset index, and exit `1`.
      - Append `entry` to `.auto/log.jsonl` (`appendJsonlLine` with trailing-newline check + `fsync`).
      - In Git mode (if multi-objective Pareto mode): call `reconcileFrontierBranches(repoRoot, sessionId, currentSegmentRunNumbers, liveFrontierRuns, entry.commit)`.
      - Delete `.auto/pending.json`.
    - If `status !== "keep"`:
      - In Git mode: call `saveAttemptPlumbing(...)`. If `{ kind: "error" }`, print hard error, **do NOT revert**, do NOT log, and exit `1`. Set `attempt_sha = result.kind === "saved" ? result.sha : "clean"`; when saved, set `entry.asi.attempt_commit = result.sha`.
      - Atomically write `.auto/pending.json` (`action: "non_keep"`, `head_before`, `attempt_sha`, `entry`).
      - In Git mode: call `discardUncommittedCode(repoRoot, sessionRoot)`. If revert fails, leave `.auto/pending.json` and report the saved `attempt_sha` and revert error, exiting `1`.
      - Append `entry` to `.auto/log.jsonl` (`appendJsonlLine` with trailing-newline check + `fsync`).
      - Delete `.auto/pending.json`.
    - Clear deferred signal hold: if a signal arrived during steps 10–11, still finish writing `.auto/last-result.txt` and printing the logged result (skipping hooks) so the caller sees the completed transaction before exiting.
12. **Persist result before hooks, fire iteration hooks, rewrite result**:
    - Render the full decision report (status badge, baseline/best/vs-best/vs-baseline/lifetime deltas, timing summary, secondary metrics, marginal confidence suppressed on discard, Pareto frontier, git summary with `git cherry-pick -n <sha>`, `.auto/last-run.log` / `.auto/last-checks.log` paths, coaching tips, periodic `compactEvery` reminder to update `## What's Been Tried` in `.auto/prompt.md`, and truncated output tail).
    - Atomically write the rendered report to `.auto/last-result.txt` **before** firing hooks (hooks can run up to 60 s total).
    - If no deferred signal arrived: fire `.auto/hooks/after.sh` and (unless `limitReached`) next-run `.auto/hooks/before.sh`; if any hook emits stdout/error, append clearly delimited hook blocks and atomically rewrite `.auto/last-result.txt`.
    - Print the final report to stdout, release the lock in `finally`, and exit `0`.

#### Other subcommands (`init`, `status`, `summary`, `config`, `doctor`)

- `init`: Accepts CLI flags or `--input <path>` / `--stdin` JSON (`--name`, `--metric-name`, `--metric-unit`, `--direction`, `--objectives`, `--objectives-file`, `--strategy`, `--adopt-untracked`, `--cwd`). In Git mode: requires born `HEAD` (at least one commit; exits `5` with exact `git commit` remedy if unborn), checks `git var GIT_COMMITTER_IDENT` (exits `5` with exact `git config` remedy if missing), enforces one session per worktree (refuses with exit `5` if `.auto/log.jsonl` exists at a different directory inside the same worktree), and runs `listUntrackedFiles` unless `--adopt-untracked` is set (exits `5` listing untracked files and the two exact exits). Acquires worktree lock, ensures `.auto/` exclude, writes config header (preserving `session_id` on re-init, recording full 40-char `initial_head` and `timestamp`), persists `selectionStrategy` if provided, fires initial `.auto/hooks/before.sh` (printing any output), releases lock, and exits `0`.
- `status`: Supports `--json` and `--cwd`. Calls `inspectLock` first to report any live in-flight run (PID, elapsed time, description, command, `.auto/last-run.log`) alongside logged stats (baseline, best, counts, Pareto frontier branches, latest run, remaining `maxIterations`, and whether `.auto/pending.json` or `.auto/last-result.txt` exists).
- `summary`: Supports `--runs <N>` (default 50) and `--cwd`. Emits `buildDeterministicSummary` for post-compaction and resume rehydration.
- `config`: Supports `--patch <json>`, repeated `--set key=value`, and `--cwd`. Displays effective config or validates and atomically patches `.auto/config.json`.
- `doctor`: Supports `--cwd`. Checks POSIX (`process.platform !== "win32"`), Node >= 20, `git`, `bash`, committer identity and born `HEAD` (when in a Git repo), warns if the skill directory sits unignored inside the worktree, warns if executable `.auto/hooks/*.sh` exist while `jq` is absent, reports `.auto/` and lock status, and notes non-git mode limitations when outside Git.

#### Validation tests in `tests/cli.test.mjs`

Cover all 24 ported engine behaviors from `pi-autoresearch` (`test-port-classification.md`) PLUS all hardening tests:

1. Phase-boundary `SIGKILL` recovery via `.auto/pending.json`: (a) keep with `HEAD === head_before` rolls forward cleanly and exits `0` without running a second benchmark; (b) keep with `HEAD === commit_sha` finishes log append and exits `0`; (c) non-keep already in log leaves post-crash edits untouched and deletes `pending.json`; (d) non-keep not in log with `currentTree === attemptTree` discards and logs; (e) non-keep not in log with post-crash edits saves a recovery ref BEFORE discarding and prints both `cherry-pick` commands; (f) non-keep with `attempt_sha: "clean"` never discards.
2. Process-group `SIGKILL` (`process.kill(-cli.pid, "SIGKILL")`) while benchmark prints continuously → verifies detached `_supervise` survives the group kill and broken stdout pipe (`EPIPE`) and kills the benchmark grandchild (zero orphans!).
3. Benchmark spawning a background child holding stdout open → `run` finishes promptly after leader exits rather than hitting timeout.
4. `METRIC` printed before >1 MiB of stdout/stderr → parsed accurately, full bytes in `.auto/last-run.log`, bounded inline tail, zero pipe deadlock.
5. Keep commit failure → exit `1`, nothing logged, working tree untouched.
6. Attempt-save failure → exit `1`, working tree NOT reverted.
7. Untracked-file preflight and unborn `HEAD` check at `init` (exit `5` with lists/remedies; `--adopt-untracked` succeeds; `doctor` warns when skill dir sits unignored in worktree).
8. `HEAD` moved by an out-of-band commit between runs → exit `5` with recovery steps; detached switch to a kept run / frontier branch succeeds; attached frontier branch detaches before keep; re-init Pareto keep preserves previous segment's frontier branches.
9. Two linked git worktrees running independent sessions simultaneously → independent `refs/worktree/autoresearch/lock` locks and distinct `<session-id>` refs/frontier branches.
10. Subdirectory session (`repo/sub/.auto/`) → walk-up discovery from `repo/sub/deep`, root-anchored `/sub/.auto/` exclude, one-session-per-worktree guard, and a real source file named `scripts/autoresearch.mjs` is committed on keep and reverted on discard.
11. Torn `.auto/log.jsonl` tail (no trailing newline) → next append inserts newline cleanly.
12. Two concurrent stale-PID lock reclaimers → Git CAS on `refs/worktree/autoresearch/lock` guarantees exactly one wins and the loser exits `4`.
13. Hook exiting immediately without reading stdin → no `EPIPE` crash; `--stdin` / `--input` JSON params with backticks in `description`; `.auto/last-result.txt` written before slow hook finishes.

### Milestone 3: Skill Documentation, Finalizer, Hook References, and `README.md`

- Port `skills/autoresearch-finalize/finalize.sh` from `/home/jonathan/Projects/pi-autoresearch` to `skills/autoresearch/scripts/finalize.sh`: restrict `is_session_file()` to `.auto` only (removing `*/autoresearch.*/*`), pass `groups_file` and `DATA_DIR` to `node -e` via `process.argv` instead of single-quoted shell interpolation, and ensure frontier branch listing matches `autoresearch/frontier/*`.
- Port `/home/jonathan/Projects/pi-autoresearch/tests/finalize_test.sh` to `tests/finalize_test.sh`, pointing it at `skills/autoresearch/scripts/finalize.sh` and updating fixtures from legacy flat filenames to `.auto/`.
- Author `skills/autoresearch/SKILL.md` (concise, under 160 lines; YAML frontmatter with `name: autoresearch` and a clear `description` only):
  - Prerequisites (POSIX, Node >= 20, `git`, `bash`; run `doctor` if unsure).
  - Running under a `/goal`-capable harness; instruct embedding the post-compaction recovery cue (`re-read .auto/prompt.md and run autoresearch summary`) in the goal and `.auto/prompt.md`, and explicitly forbid baking an absolute skill CLI path into `.auto/prompt.md` (reload the skill instead so Move path changes never break).
  - Tool-timeout contract: set the harness shell tool timeout higher than `timeoutSeconds + checksTimeoutSeconds + 60s` (or tune both in `.auto/config.json`, or run in background and recover via `status` / `.auto/last-result.txt`).
  - CLI command summary (`init`, `run`, `status`, `summary`, `config`, `doctor`) using `node <skill-dir>/scripts/autoresearch.mjs`, recommending `--stdin` JSON heredoc (`<<'EOF'`) when descriptions contain backticks/code, and listing documented exit codes (`0`, `1`, `2`, `3`, `4`, `5`, `129`/`130`/`143`).
  - `.auto/` workspace files, one-session-per-worktree rule, non-git mode limitations (no commits or discard reverts), and git-only snapshotting caveat (Mjolnir suspend / cross-target Move drops `.auto/` and `refs/autoresearch/*`, while kept commits and Pareto frontier branches survive).
  - Pareto frontier workflow (`git switch --detach autoresearch/frontier/<session-id>/run-<N>`), `.auto/measure.sh`, `.auto/checks.sh`, `.auto/ideas.md`, and pointers to `references/finalize.md` and `references/hooks.md`.
- Port `skills/autoresearch-finalize/SKILL.md` to `skills/autoresearch/references/finalize.md` (no Pi frontmatter; points to `bash <SKILL_DIR>/scripts/finalize.sh` and `.auto/log.jsonl`).
- Port `skills/autoresearch-hooks/SKILL.md` to `skills/autoresearch/references/hooks.md` and copy `skills/autoresearch-hooks/examples/**` to `skills/autoresearch/references/hook-examples/`. Document inline `before.sh`/`after.sh` execution inside `init`/`run`, explicitly instruct `chmod +x .auto/hooks/<stage>.sh` after copying any example, and remove Pi session-tree references.
- Write `README.md` with prerequisites, plain two-line install instructions (`ln -s` or `cp -r` into `~/.claude/skills/autoresearch`, `~/.codex/skills/autoresearch`, `~/.agents/skills/autoresearch`, etc.), CLI quick reference, git-only snapshotting caveat, and MIT attribution to Tobi Lutke and David Cortés (`pi-autoresearch`).

### Milestone 4: Full Validation, Sync-Budget Audit, and Git Commit

Run `npm test` (all `.test.mjs` unit + CLI suites and `tests/finalize_test.sh`), verify zero Pi/TypeBox references in `skills/autoresearch/`, confirm file count and uncompressed byte size are well inside Mjolnir's skill sync budget (1,024 files, 1 MiB/file, 4 MiB archive), commit cleanly on `main` in `/home/jonathan/Projects/autoresearch-skill`, and populate `Progress` and `Outcomes & Retrospective`.


## Concrete Steps

All commands execute with working directory `/home/jonathan/Projects/autoresearch-skill`:

1. Initialize repository structure:

       mkdir -p /home/jonathan/Projects/autoresearch-skill
       cd /home/jonathan/Projects/autoresearch-skill
       git init -b main
       mkdir -p skills/autoresearch/scripts/lib skills/autoresearch/references/hook-examples/before skills/autoresearch/references/hook-examples/after tests

2. Validate Milestone 1 (library unit tests):

       cd /home/jonathan/Projects/autoresearch-skill
       node --test tests/*.test.mjs

   Expected: all unit test files pass with zero failures.

3. Validate Milestone 2 (CLI + supervisor + crash/concurrency suite):

       cd /home/jonathan/Projects/autoresearch-skill
       node skills/autoresearch/scripts/autoresearch.mjs doctor
       node --test tests/cli.test.mjs

   Expected: `doctor` exits `0` showing POSIX, Node >= 20, `git`, `bash`, and committer identity; `tests/cli.test.mjs` passes all ported engine cases and all hardening/crash tests.

4. Validate Milestone 3 and Milestone 4 (complete test suite + sync-budget audit):

       cd /home/jonathan/Projects/autoresearch-skill
       npm test
       grep -rn "@earendil-works\|typebox" skills/autoresearch/ || true
       find skills/autoresearch -type f | wc -l
       du -sh skills/autoresearch

   Expected: `npm test` exits `0` (all `.test.mjs` suites and `tests/finalize_test.sh` pass); grep prints nothing; file count is ~25–30 files; size is under 250 KiB.


## Validation and Acceptance

Acceptance is defined by observable behavior:

- **Zero external dependencies and sync budget**: `package.json` has no `dependencies`, no `node_modules` exists, zero Pi/TypeBox imports exist in `skills/autoresearch/`, and `skills/autoresearch/` is under 50 files and 500 KiB.
- **Library parity**: `node --test tests/*.test.mjs` passes all ported unit tests plus new tests for `metrics`, `confidence`, `config`, `lock`, `git`, and `supervisor`.
- **Crash-safe CLI lifecycle**: `tests/cli.test.mjs` proves all 24 ported engine behaviors and all 13 hardening behaviors (phase-boundary `SIGKILL` recovery without deleting post-crash edits, process-group `SIGKILL` under continuous output leaving zero orphans, background stdout holder exit, >1 MiB `METRIC` streaming, commit-failure safety, attempt-save-failure safety, untracked-file & unborn-HEAD preflight, out-of-band `HEAD` refusal & segment-scoped Pareto pruning & frontier-HEAD detach, two linked worktrees, subdirectory session + `scripts/autoresearch.mjs` kept/reverted, torn log tail, concurrent stale-lock CAS reclaimers, early-exit hook `EPIPE` safety, `--stdin` JSON with backticks, and `.auto/last-result.txt` written before hooks).
- **Finalizer parity**: `bash tests/finalize_test.sh` passes every case against `skills/autoresearch/scripts/finalize.sh`.
- **Doctor and docs**: `node skills/autoresearch/scripts/autoresearch.mjs doctor` exits `0` on Linux/macOS with Node >= 20, `git`, and `bash`, and `SKILL.md` contains no hardcoded absolute paths or Pi commands.


## Idempotence and Recovery

Creating `/home/jonathan/Projects/autoresearch-skill` leaves `/home/jonathan/Projects/pi-autoresearch` and the Mjolnir workspace untouched. Within any target repository, `init` and `ensureAutoGitExcluded` are idempotent; re-initializing appends a new segment header without deleting history. Every log mutation checks trailing newlines and calls `fsync`, every config/pending/prev-learning/last-result rewrite uses temp-file + `fsync` + atomic rename, `.auto/pending.json` deterministically reconciles interrupted commits or reverts on the next command without destroying post-crash edits (and ends the invocation cleanly), and `refs/worktree/autoresearch/lock` uses Git compare-and-swap with `LC_ALL=C TZ=UTC` start-time tokens so locks never race or wedge after `SIGKILL` or PID reuse.


## Artifacts and Notes

Target repository layout:

    /home/jonathan/Projects/autoresearch-skill/
    ├── .agents/
    │   └── plans/
    │       └── port-pi-autoresearch.md
    ├── .gitignore
    ├── LICENSE
    ├── README.md
    ├── package.json
    ├── tests/
    │   ├── baseline.test.mjs
    │   ├── cli.test.mjs
    │   ├── compaction.test.mjs
    │   ├── confidence.test.mjs
    │   ├── config.test.mjs
    │   ├── experiment-tips.test.mjs
    │   ├── finalize_test.sh
    │   ├── git.test.mjs
    │   ├── jsonl-helpers.test.mjs
    │   ├── lock.test.mjs
    │   ├── metrics.test.mjs
    │   ├── pareto.test.mjs
    │   ├── paths.test.mjs
    │   ├── projection.test.mjs
    │   ├── secondary-direction.test.mjs
    │   ├── supervisor.test.mjs
    │   └── timing.test.mjs
    └── skills/
        └── autoresearch/
            ├── SKILL.md
            ├── references/
            │   ├── finalize.md
            │   ├── hooks.md
            │   └── hook-examples/
            │       ├── README.md
            │       ├── before/*.sh
            │       └── after/*.sh
            └── scripts/
                ├── autoresearch.mjs
                ├── finalize.sh
                └── lib/
                    ├── compaction.mjs
                    ├── confidence.mjs
                    ├── config.mjs
                    ├── git.mjs
                    ├── hooks.mjs
                    ├── jsonl.mjs
                    ├── lock.mjs
                    ├── metrics.mjs
                    ├── pareto.mjs
                    ├── paths.mjs
                    ├── projection.mjs
                    ├── runner.mjs
                    ├── supervisor.mjs
                    ├── timing.mjs
                    └── tips.mjs


## Interfaces and Dependencies

Runtime dependencies: POSIX OS (Linux or macOS), Node.js >= 20 (built-ins only: `node:fs`, `node:path`, `node:child_process`, `node:crypto`, `node:os`, `node:string_decoder`, `node:util`), `git`, and `bash` (plus optional `jq` for user-authored shell hooks). Zero third-party npm packages.

CLI interface for `skills/autoresearch/scripts/autoresearch.mjs`:

    node <skill-dir>/scripts/autoresearch.mjs init \
      [--input <file> | --stdin] \
      --name <string> \
      [--metric-name <string> [--metric-unit <string>] [--direction lower|higher]] \
      [--objectives <json-array> | --objectives-file <path>] \
      [--strategy geomean|pareto] \
      [--adopt-untracked] \
      [--cwd <dir>]

    node <skill-dir>/scripts/autoresearch.mjs run \
      [--input <file> | --stdin] \
      --description <string> \
      [--hypothesis <string>] \
      [--prev-learning <string>] \
      [--command <string>] \
      [--timeout <seconds>] \
      [--checks-timeout <seconds>] \
      [--keep-on-tie] \
      [--revisits-run <int>] \
      [--asi <json-object>] \
      [--cwd <dir>]

    node <skill-dir>/scripts/autoresearch.mjs status [--json] [--cwd <dir>]
    node <skill-dir>/scripts/autoresearch.mjs summary [--runs <int>] [--cwd <dir>]
    node <skill-dir>/scripts/autoresearch.mjs config [--patch <json>] [--set key=value ...] [--cwd <dir>]
    node <skill-dir>/scripts/autoresearch.mjs doctor [--cwd <dir>]

Documented exit codes:

    0          Success (all logged run outcomes: keep, discard, crash, checks_failed, pending recovery completed, and clean maxIterations stop)
    1          Runtime, Git, supervisor, or filesystem error (commit/attempt-save/revert failure; never logs failed mutations)
    2          CLI usage or argument validation error (missing flag, invalid JSON, custom-command guardrail violation)
    3          Benchmark format error (passing benchmark missing required METRIC or invalid non-positive higher objective; not logged, Git untouched)
    4          Lock contention (another live autoresearch process holds this worktree's lock, or non-git lock exists)
    5          Preflight or state error (uninitialized session, unborn HEAD, missing committer identity, untracked files at init, unexpected HEAD, nested .auto/, unrecoverable pending.json)
    129/130/143  Interrupted by SIGHUP / SIGINT / SIGTERM during benchmark or checks (process group killed, nothing logged, nothing reverted)

Data file contract (`.auto/` only; git-excluded via `git rev-parse --git-path info/exclude`):

    .auto/log.jsonl        append-only JSONL: {"type":"config","session_id":...,"initial_head":...,"timestamp":...,"name":...,"metricName":...,"metricUnit":...,"bestDirection":...,"objectives"?:[...]} and {"run":N,"commit":"<40-hex>","metric":...,"metrics":{...},"status":"keep|discard|crash|checks_failed","description":...,"timestamp":...,"segment":...,"confidence":...,"timing":...,"asi":{...}}
    .auto/config.json      optional JSON config overrides (maxIterations, compactEvery, experimentTimeGoalSeconds, timeoutSeconds, checksTimeoutSeconds, selectionStrategy, objectiveWeights, objectiveDirections, maxRegressionPercent)
    .auto/prompt.md        optimization playbook (no hardcoded absolute skill path)
    .auto/measure.sh       benchmark script emitting METRIC name=value and optional TIMING start|end name [unix-ms]
    .auto/checks.sh        optional correctness script
    .auto/ideas.md         optional backlog of ideas and dead ends
    .auto/hooks/before.sh  optional executable pre-iteration hook (JSON stdin -> stdout steer)
    .auto/hooks/after.sh   optional executable post-iteration hook (JSON stdin -> stdout steer)
    .auto/last-run.log     overwriting full benchmark output from byte 0
    .auto/last-checks.log  overwriting full checks output
    .auto/last-result.txt  final rendered CLI output written before hooks and rewritten with hook output
    .auto/pending.json     ephemeral write-ahead journal during commit/revert window only

Git ref namespace (per-session and per-worktree):

    refs/worktree/autoresearch/lock                                per-worktree CAS lock blob ref
    refs/autoresearch/<session-id>/attempts/<run>                  saved non-kept attempt commit (full SHA also in entry.asi.attempt_commit)
    refs/autoresearch/<session-id>/recovery/<run>-<ts>             saved post-crash working tree before pending non-keep discard
    refs/heads/autoresearch/frontier/<session-id>/run-<N>          live Pareto frontier specialist branches (segment-scoped reconciliation)


---

Revision note (2026-12-03 01:21Z): Folded MJ Advisor's second-pass review into the ExecPlan: added tree-hash comparison and recovery-ref protection during pending non-keep recovery (never discarding unsaved post-crash edits) plus end-invocation semantics after recovery; detached `_supervise` itself with argv launch spec, stdout/stderr `EPIPE` error handlers, and `pgid` reporting on `fd 3`; replaced rename-reclaim locking with Git CAS on `refs/worktree/autoresearch/lock` (`LC_ALL=C TZ=UTC` start-time tokens) and non-auto-reclaimed `.auto/.run.lock` outside Git; scoped Pareto branch pruning to the current segment and detached attached frontier `HEAD`s before keeping; deferred signals across steps 10–11; wrote `.auto/last-result.txt` before hooks and rewrote after; staged keeps in the real index and copied the real index for attempts; required born `HEAD` at `init`; ensured exclude before pending recovery; added `-m` reflog messages; stated one-session-per-worktree and non-git-mode limits explicitly; fixed step-number typo.

Revision note (2026-12-03 02:18Z): Recorded completion of Milestones 1–4, Codex-sandbox `ppid` reparenting watchdog + `fs.createWriteStream` fd 1/2 + `/proc/self/stat` PID-namespace guard discoveries, Git ignored-`.auto` bracket-glob pathspec fix, and final validation results (139/139 tests passing; 30 files / 256 KiB skill bundle).
