import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readConfig, writeConfigPatch, readTimeouts, readExperimentTimeGoalSeconds } from '../skills/autoresearch/scripts/lib/config.mjs';
test('config defaults and atomic patches', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  try {
    assert.deepEqual(readTimeouts(root), {
      timeoutSeconds: 600,
      checksTimeoutSeconds: 300
    });
    writeConfigPatch(root, {
      timeoutSeconds: 3,
      workingDir: 'bad'
    });
    assert.equal(readConfig(root).timeoutSeconds, 3);
    assert.equal(readExperimentTimeGoalSeconds(root), 300);
    assert.equal(readConfig(root).workingDir, undefined);
  } finally {
    fs.rmSync(root, {
      recursive: true,
      force: true
    });
  }
});
