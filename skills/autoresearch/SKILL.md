---
name: autoresearch
description: Run autonomous optimization loops and benchmarks, explore multi-objective Pareto frontiers, finalize kept commits into clean review branches, and customize iterations with hooks.
---

# Autoresearch

Iteratively change code, benchmark it, check correctness, and keep improvements. Requires POSIX (Linux or macOS), Node >= 20, `git`, and `bash`; `jq` is optional for user hooks. If unsure, run `node <skill-dir>/scripts/autoresearch.mjs doctor` first.

Use a `/goal`-capable harness for autonomous looping. Put the recovery cue **“re-read .auto/prompt.md and run autoresearch summary”** in both the goal and `.auto/prompt.md`. Never hardcode the skill's absolute path in `.auto/prompt.md`: reload the skill to find it after compaction or Move; paths change and skill sync strips executable bits.

Create a focused playbook in `.auto/prompt.md`, a repeatable benchmark in `.auto/measure.sh`, and optionally correctness checks in `.auto/checks.sh` and a backlog in `.auto/ideas.md`. The benchmark prints `METRIC name=value` for each objective and may print `TIMING start|end name [unix-ms]`. Checks must exit zero for a passing candidate. Establish a baseline, then make one focused change per iteration, record the hypothesis and learning, and continue until the goal or iteration limit is reached. Review failures and avoid repeating failed ideas.

Set the shell tool timeout higher than `timeoutSeconds + checksTimeoutSeconds + 60s` (with `noisePercent`, use `3 * timeoutSeconds + checksTimeoutSeconds + 60s` for up to three measurements); alternatively tune both in `.auto/config.json`, or run in the background and recover with `status` and `.auto/last-result.txt`.

## CLI

Invoke every command with `node <skill-dir>/scripts/autoresearch.mjs <cmd>`:

```text
init [--input <file> | --stdin] --name <name> [--metric-name <name> [--metric-unit <unit>] [--direction lower|higher]] [--objectives <json-array> | --objectives-file <path>] [--strategy geomean|pareto] [--adopt-untracked] [--cwd <dir>]
run [--input <file> | --stdin] --description <text> [--hypothesis <text>] [--prev-learning <text>] [--command <command>] [--timeout <seconds>] [--checks-timeout <seconds>] [--keep-on-tie] [--revisits-run <int>] [--asi <json-object>] [--cwd <dir>]
status [--json] [--cwd <dir>]
summary [--report] [--runs <int>] [--cwd <dir>]
config [--patch <json>] [--set key=value ...] [--cwd <dir>]
doctor [--cwd <dir>]
```

When descriptions or hypotheses contain backticks or code snippets, prefer a quoted JSON heredoc to avoid shell interpolation:

```bash
node <skill-dir>/scripts/autoresearch.mjs run --stdin <<'EOF'
{"description":"Optimize `parse()`", "hypothesis":"Avoid repeated allocations"}
EOF
```

Exit codes: `0` success, including logged discard/crash/checks failure and pending recovery; `1` runtime, Git, supervisor, or filesystem error; `2` usage or argument error; `3` benchmark format error; `4` lock contention; `5` preflight or state error; `129`, `130`, `143` interrupted by SIGHUP, SIGINT, SIGTERM respectively.

## Workspace

| Path | Purpose |
| --- | --- |
| `.auto/log.jsonl` | Append-only history and sole source of truth |
| `.auto/prompt.md` | Goal, playbook, recovery cue |
| `.auto/measure.sh`, `.auto/checks.sh` | Benchmark and optional correctness gate |
| `.auto/config.json` | Live settings, including timeouts, iteration limit and selection strategy |
| `.auto/ideas.md` | Optional ideas and dead ends |
| `.auto/hooks/{before,after}.sh` | Optional executable iteration hooks |
| `.auto/last-run.log`, `.auto/last-checks.log` | Latest full command output |
| `.auto/last-result.txt` | Latest rendered result, useful after interruption |
| `.auto/pending.json` | Temporary commit/revert recovery journal |

`.auto/` is automatically excluded via `.git/info/exclude`. Use one session per Git worktree; use `git worktree add` for parallel sessions. Non-git mode logs and runs but makes no commits and does not automatically revert discards. Git-only snapshotting, including Mjolnir suspend or cross-target Move, drops `.auto/` and `refs/autoresearch/*`; kept commits and Pareto frontier branches survive. Back up the session files separately if needed.

Set `noisePercent` in `.auto/config.json` to confirm borderline results with two measurements and a tiebreaker; mark monitor-only metrics in `informationalMetrics` to suppress tradeoff tips. Reserve `--keep-on-tie` for deliberate simplifications or secondary-workload wins, not routine runs.

When optimizing two workloads (such as short and long context), declare both at `init` with `geomean` and `maxRegressionPercent`, or `pareto`; subsample the slower workload inside `.auto/measure.sh`. Alternatively promote a secondary metric mid-session using `objectiveWeights` in `.auto/config.json`. With multiple objectives choose `geomean` or `pareto` selection. Pareto mode retains non-dominated specialists as `autoresearch/frontier/<session-id>/run-<N>` branches. Explore one with `git switch --detach autoresearch/frontier/<session-id>/run-<N>`; do not check out frontier branches directly.

For clean review branches, read [finalize.md](references/finalize.md). For hook contracts and examples, read [hooks.md](references/hooks.md).
