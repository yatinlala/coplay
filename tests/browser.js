import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

export const executablePath = process.env.CHROMIUM ?? chromium.executablePath();
const path = resolve('dist');
export const id = createHash('sha256').update(path).digest('hex').slice(0, 32)
  .replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));

export function profile(browser = executablePath) {
  return chromium.launchPersistentContext('', {
    channel: 'chromium', executablePath: browser,
    args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
}

export async function openPopup(page) {
  const popup = await page.context().newPage();
  await page.bringToFront();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  return popup;
}
