# Peacock player observations

These measurements are from individual sessions, not constants. The adapter
uses content seconds for synchronization and measures the raw offset again
when the segment changes. Use [the live testing guide](live-testing.md) to
check behavior after player changes.

## Content time and seeking

- Capture a live trace of seeks, seek-related waiting and an ad break.
  One session: countdown visible ~76 s, same video and continuously
  advancing time. Separate paused reading: raw 1022.14 / 3557.55 vs UI
  932 / 3543 seconds. Do not assume a fixed offset or known pre-roll.
- Check UI clocks across a break and two subsequent seeks. Second trace:
  UI total 59:03, raw duration 3542.539 s. At 14:11 raw was 851.108 s.
  Countdown visible 45.009–106.002 s into recording; clocks absent for
  all 244 countdown samples and two more samples (500 ms). Wait for
  stable content evidence, not just countdown disappearance. After the
  break, native seeks to 18:02 and 15:48 landed at raw 1142.060 and
  1008.060 s (+60.060 s each). UI ticks are coarse; do not use them
  directly for subsecond drift correction or infer offset from wall time.
- Seek across an already watched break in both directions, same session.
  Native seeks: 13:29 → raw 809.000, 13:53 → 833.000, 15:55 → 1015.060.
  No countdown or clock loss. Offset depends on target segment, not ads
  watched since launch. During scrubbing UI time previews a target before
  raw time changes; use completed seeks, not previews, for calibration.
- Live Windows Chrome console: `input[data-testid="scrubber-bar"]` is
  a range in content seconds (max 3543). Dispatch bubbling mousedown,
  set the native HTMLInputElement value, dispatch bubbling input, then
  mouseup. Input alone did not seek. Targets 975, 810, 965 landed at
  raw 1035.060, 810.000, 1025.060 respectively. No React bridge needed
  for these tests; old pips-wrapper ancestor no longer exposed seek.
- Playwright isolated-world test of `src/adapters/peacock/seek.ts` on
  Windows Chrome. At seeked, content 975/965 → raw 1035.060/1025.060.
  UI ticked +1 s during each 1.2 s paused interval, raw stayed fixed.
  Do not use slider alone for drift, or auto-play to fix UI. See `docs/live-testing.md`.
- Peacock Player (`src/adapters/peacock/player.ts`), live in an isolated
  world: subsecond seeks paused, playing (<1 s correction) and across the watched
  break landed within 0.02 s in 70–381 ms; no false user intents.
- Installed extension, two live Peacock windows on one machine and account
  (historical local test): play, pause and seek from either side, gap
  at most 79 ms in 11 readings. Scripted controls, no ads, local ICE only.
- Real mouse clicks on native controls from either window, playing, paused,
  several at once and from both sides at once.

## Ad breaks and player replacement

Covered by `tests/peacock-sim.js` or `tests/party.spec.js`:

  - Seeking over an unwatched break while playing: raw time jumps to the ad,
    the countdown follows up to ~0.9 s later, the scrubber is on the target.
  - While paused the ad may wait without any countdown, ignoring all but play.
  - The countdown can vanish with 30 s or more of the ad left.
  - After an ad the scrubber reads 0, then can be ~17 s wrong until a seek.
  - The ±10 s buttons can move the video before the scrubber follows.
  - Watched breaks are skipped by a raw jump; landing on a break's edge
    replays the ad silently. Only the last break of a long seek is played.
  - After ~10 s without network Peacock shows `/watch/error`, and comes back
    by itself with a new video element.
  - Two windows of one browser and login get an error page every ~10 min,
    paired or not; one window alone played 23 min without.
  - Its "Something went wrong" page first pauses the video, without any click,
    and Dismiss leads back to the video or to the episode list.
  - One episode has two URLs: `/vod/_/<id>` and `/vod/GMO_…/<id>`.
