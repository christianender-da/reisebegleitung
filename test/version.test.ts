import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION } from '../app/src/config.ts';

// Die eigenständige App zeigt VERSION an – sie muss zur Paketversion passen (2026-12-16 stand dort noch 0.15.0 bei Paket 0.17.0)
test('App-Version = Paketversion', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.equal(VERSION, pkg.version);
});
