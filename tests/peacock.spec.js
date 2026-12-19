import { test, expect } from '@playwright/test';
import { seekPeacock } from '../src/adapters/peacock-seek.ts';

test.use({launchOptions: {executablePath: process.env.CHROMIUM}});

test('Peacock seeks use content seconds and commit on mouseup', async ({page}) => {
  await page.setContent(`
    <input data-testid="scrubber-bar" type="range" max="3543" value="965">
    <div data-testid="countdown" hidden>Ad</div>
    <output></output>`);
  await page.evaluate(() => {
    for (const event of ['mousedown', 'input', 'mouseup']) {
      document.addEventListener(event, e => {
        document.querySelector('output').textContent += `${event}:${e.target.value};`;
      });
    }
  });
  await page.evaluate(seekPeacock, 975);
  const committed = 'mousedown:965;input:975;mouseup:975;';
  await expect(page.locator('output')).toHaveText(committed);
  for (const value of [NaN, -1, 3544]) {
    await expect(page.evaluate(seekPeacock, value)).rejects.toThrow('Invalid Peacock content position');
  }
  await page.locator('div').evaluate(el => { el.hidden = false; });
  await expect(page.evaluate(seekPeacock, 965)).rejects.toThrow('controls unavailable');
  await page.locator('input').evaluate(el => el.remove());
  await expect(page.evaluate(seekPeacock, 965)).rejects.toThrow('controls unavailable');
  await expect(page.locator('output')).toHaveText(committed);
});
