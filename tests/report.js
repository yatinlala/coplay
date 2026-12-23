import test from 'node:test';
import assert from 'node:assert/strict';
import { note, report } from '../src/diagnostics/report.ts';

test('report redacts string values without losing JSON structure or emitting pairing codes', () => {
  globalThis.chrome = {runtime: {getManifest: () => ({version: 'test'})}};
  const error = 'Failed to load https://example.org/private';
  note(error);
  note('COPLAY1:sensitive FINGER1:sensitive');
  const saved = report({error, away: false, rtt: 2, code: 'sensitive', text: {code: 'sensitive'}}, ['at ::1', 'fe80::1', 'at ::ffff:192.0.2.17 port']);
  assert.deepEqual(saved.state, {error: 'Failed to load [removed]', away: false, rtt: 2});
  assert.doesNotMatch(JSON.stringify(saved), /private|sensitive|::1|0\.2\.17/);
});
