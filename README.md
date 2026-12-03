# Autoresearch skill

An agent skill for autonomous optimization: edit, benchmark, check, keep improvements, explore Pareto frontiers, and turn kept changes into review branches. Optional iteration hooks add custom feedback.

Requires POSIX (Linux or macOS), Node >= 20, `git`, and `bash`; `jq` is optional for user hooks. Install into a skill directory (for example `~/.claude/skills`, `~/.codex/skills`, or `~/.agents/skills`) with either command:

```bash
ln -s "$PWD/skills/autoresearch" ~/.agents/skills/autoresearch
cp -r skills/autoresearch ~/.agents/skills/autoresearch
```

Create the parent directory first and choose one command, adjusting the destination for your harness. Load the skill for the full workflow. CLI quick reference: `node <skill-dir>/scripts/autoresearch.mjs` followed by `init`, `run`, `status`, `summary`, `config`, or `doctor`.

Git-only snapshotting such as Mjolnir suspend or cross-target Move drops excluded `.auto/` session files and `refs/autoresearch/*`; kept commits and Pareto frontier branches survive. Back up session files separately if needed.

MIT licensed. Ported from [pi-autoresearch](https://github.com/davebcn87/pi-autoresearch), copyright Tobi Lutke and David Cortés.
