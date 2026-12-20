import { executablePath } from './browser';
import { test, expect } from '@playwright/test';
import { build } from 'vite';

test.use({launchOptions: {executablePath}});

test('Peacock seeks use content seconds and commit on mouseup', async ({page}) => {
  // page.evaluate serializes a function without its imported DOM helpers.
  const [{output}] = await build({configFile: false, logLevel: 'error', build: {
    write: false, lib: {entry: 'src/adapters/peacock/seek.ts', formats: ['iife'], name: 'coplay'},
  }});
  const seek = seconds => page.evaluate(value => coplay.seekPeacock(value), seconds);
  await page.setContent(`
    <input data-testid="scrubber-bar" type="range" max="3543" value="965">
    <div data-testid="countdown" hidden>Ad</div>
    <output></output>`);
  await page.addScriptTag({content: output[0].code});
  await page.evaluate(() => {
    for (const event of ['mousedown', 'input', 'mouseup']) {
      document.addEventListener(event, e => {
        document.querySelector('output').textContent += `${event}:${e.target.value};`;
      });
    }
  });
  await seek(975);
  const committed = 'mousedown:965;input:975;mouseup:975;';
  await expect(page.locator('output')).toHaveText(committed);
  for (const value of [NaN, -1, 3544]) {
    await expect(seek(value)).rejects.toThrow('Invalid Peacock content position');
  }
  await page.locator('div').evaluate(el => { el.hidden = false; });
  await expect(seek(965)).rejects.toThrow('controls unavailable');
  await page.locator('input').evaluate(el => el.remove());
  await expect(seek(965)).rejects.toThrow('controls unavailable');
  await expect(page.locator('output')).toHaveText(committed);
});
