import { expect, test } from '@playwright/test';
import { profile, openPopup } from './browser';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

test('packaged popup observes native controls and exports a local trace across replacement', async ({}, info) => {
  const clip = info.outputPath('clip.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=size=160x90:rate=5:duration=32', '-c:v', 'libvpx', clip]);
  const context = await profile();
  try {
    const page = context.pages()[0];
    const media = (await readFile(clip)).toString("base64");
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: `
          <title>private-title</title><video muted controls src="data:video/webm;base64,${media}"></video>
          <div class="playback-container">
            <span>15:32</span> / <span>59:03</span>
            <span data-testid="countdown" hidden>Ad 1:15</span>
            <span role="slider" aria-valuetext="private 15:32 of 59:03"></span>
          </div><p>private 12:34</p>` }));
    await page.goto('https://www.peacocktv.com/watch/private-id');
    const video = page.locator('video');
    let popup = await openPopup(page);
    await expect(popup.locator('#pair')).toBeVisible();
    await expect(popup.locator('pre')).toBeHidden();
    const shot = name => popup.locator('body').screenshot({path: info.outputPath(name + '.png')});
    await shot('idle');
    await popup.click('summary');
    await expect(popup.locator('pre')).toContainText('32.00');
    await expect(popup.locator('pre')).toContainText('UI clocks: 15:32 · 59:03');
    await popup.click('#record');
    await expect(popup.locator("#count")).toContainText("Recording");
    await popup.close();
    popup = await openPopup(page);
    await popup.click('summary');
    await expect(popup.locator("#count")).toContainText("Recording");
    await video.evaluate(v => v.play());
    await expect(video).toHaveJSProperty('paused', false);
    await video.evaluate(v => v.pause());
    await expect(video).toHaveJSProperty('paused', true);
    await video.evaluate(v => { v.currentTime += 10; });
    await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(10);
    await page.evaluate(() => {
      const video = document.querySelector('video');
      video.replaceWith(video.cloneNode());
      document.querySelector('[data-testid=countdown]').hidden = false;
      document.querySelector('.playback-container > span').textContent = '1:00:03';
    });
    await expect(popup.locator('pre')).toContainText('countdown: visible');
    await popup.click('#record');
    await expect(popup.locator('#count')).toContainText('Idle');
    await shot('popup');
    const downloading = popup.waitForEvent('download');
    await popup.click('#export');
    const text = await readFile(await (await downloading).path(), 'utf8');
    expect(text).not.toMatch(/private|peacocktv/);
    const trace = JSON.parse(text);
    expect(trace.map(entry => entry.event)).toEqual(expect.arrayContaining(['play','pause','seeking']));
    expect(trace[0].state.clocks).toEqual(['15:32', '59:03']);
    expect(trace.at(-1).state.clocks).toEqual(['1:00:03', '59:03', '15:32']);
    expect(trace.at(-1).state).toMatchObject({video: {generation: 2}, signals: {countdown: true}});
  } finally {
    await context.close();
  }
});
