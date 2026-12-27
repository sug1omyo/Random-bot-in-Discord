import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimSingleInstance, isInstanceRunning } from '../src/utils/singleInstance.js';

test('only one process can claim a role', { skip: process.platform !== 'win32' }, async () => {
  const role = `test-${process.pid}`;
  assert.equal(await isInstanceRunning(role), false);
  assert.equal(await claimSingleInstance(role), true);
  assert.equal(await isInstanceRunning(role), true);
  assert.equal(await claimSingleInstance(role), false);
  assert.equal(await claimSingleInstance(`${role}-other`), true);
});
