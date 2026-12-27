import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';
import { dashboardDir } from '../../apps/server/src/static';

let root: string;
const cwd = process.cwd();
const built = (base: string) => path.join(base, 'apps', 'web', 'dist', 'client');

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dash-dir-')));
  fs.mkdirSync(path.join(root, 'apps', 'server'), { recursive: true });
});

afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(root, { recursive: true, force: true });
});

test('repo root cwd resolves apps/web build', () => {
  fs.mkdirSync(built(root), { recursive: true });
  process.chdir(root);
  assert.equal(dashboardDir(), built(root));
});

test('apps/server cwd (root `bun run dev`) resolves the sibling web build', () => {
  fs.mkdirSync(built(root), { recursive: true });
  process.chdir(path.join(root, 'apps', 'server'));
  assert.equal(path.resolve(dashboardDir()), built(root));
});

test('no build anywhere falls back to the cwd layout', () => {
  process.chdir(root);
  assert.equal(dashboardDir(), built(root));
});
