import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sessionFilePath, discoverSessionRoot, ensureParentDir, hookScriptPath } from '../skills/autoresearch/scripts/lib/paths.mjs';
test('session discovery is bounded and .auto only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paths-'));
  try {
    const nested = path.join(root, 'sub', 'deep');
    fs.mkdirSync(nested, {
      recursive: true
    });
    const log = sessionFilePath(root, 'log');
    ensureParentDir(log);
    assert.equal(discoverSessionRoot(nested, root), null);
    assert.equal(discoverSessionRoot(nested, root, {
      allowUninit: true
    }), root);
    fs.writeFileSync(log, '');
    assert.equal(discoverSessionRoot(nested, root), root);
    assert.equal(discoverSessionRoot(nested, path.join(root, 'sub')), null);
    assert.equal(hookScriptPath(root, 'before'), path.join(root, '.auto/hooks/before.sh'));
  } finally {
    fs.rmSync(root, {
      recursive: true,
      force: true
    });
  }
});
test('discovery accepts filesystem root as boundary', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paths-root-'));
  try {
    fs.mkdirSync(path.join(root, '.auto'));
    fs.writeFileSync(path.join(root, '.auto/log.jsonl'), '');
    fs.mkdirSync(path.join(root, 'deep'));
    assert.equal(discoverSessionRoot(path.join(root, 'deep'), '/'), root);
  } finally { fs.rmSync(root, {recursive:true, force:true}); }
});
