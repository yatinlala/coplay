import { defineConfig } from '@playwright/test';

// The adapter tests run with Peacock's ad map and with the measurements that replace a
// missing map.
export default defineConfig({
  testDir: 'tests',
  testIgnore: 'network/**', // These tests run only inside tests/network/lab.sh.
  projects: [
    {name: 'default', testMatch: '*.spec.js'},
    {name: 'mapped', testMatch: 'adapter.spec.js', use: {mapped: true}},
  ],
});
