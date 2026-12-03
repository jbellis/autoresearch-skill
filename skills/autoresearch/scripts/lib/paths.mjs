import * as fs from 'node:fs';
import * as path from 'node:path';
export const AUTO_DIR = '.auto';
const files = {
  log: 'log.jsonl',
  prompt: 'prompt.md',
  ideas: 'ideas.md',
  checks: 'checks.sh',
  measure: 'measure.sh',
  config: 'config.json',
  pending: 'pending.json',
  lastRunLog: 'last-run.log',
  lastChecksLog: 'last-checks.log',
  lastResult: 'last-result.txt'
};
export function sessionFilePath(root, kind) {
  if (!(kind in files)) throw new Error(`Unknown session file: ${kind}`);
  return path.join(root, AUTO_DIR, files[kind]);
}
export function hookScriptPath(root, stage) {
  if (!['before', 'after'].includes(stage)) throw new Error(`Unknown hook: ${stage}`);
  return path.join(root, AUTO_DIR, 'hooks', `${stage}.sh`);
}
export function ensureParentDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), {
    recursive: true
  });
}
export function discoverSessionRoot(startDir, boundaryRoot, opts = {}) {
  let dir = path.resolve(startDir);
  const boundary = path.resolve(boundaryRoot);
  const boundaryPrefix = boundary.endsWith(path.sep) ? boundary : boundary + path.sep;
  if (dir !== boundary && !dir.startsWith(boundaryPrefix)) return null;
  let fallback = null;
  while (true) {
    if (fs.existsSync(sessionFilePath(dir, 'log'))) return dir;
    if (!fallback && opts.allowUninit && fs.existsSync(path.join(dir, AUTO_DIR))) fallback = dir;
    if (dir === boundary) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return fallback;
}
