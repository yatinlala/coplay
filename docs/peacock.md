# Peacock player observations

These measurements describe individual sessions and are not constants. The adapter
synchronizes in content seconds. It calculates them from Peacock's ad map if one is
available, and otherwise measures the raw offset again when the segment changes. After
Peacock changes its player, use [the live testing guide](live-testing.md) to verify this
behavior.

## Content time and seeking

- First live trace, with seeks, seek-related waiting and an ad break. The countdown was
  visible for about 76 s, while the same video element advanced continuously. In a
  separate reading while paused, raw time was 1022.14 of 3557.55 s and the UI displayed
  932 of 3543 s. Do not assume a fixed offset or a known pre-roll.
- Second trace, with UI clocks across a break and two subsequent seeks. The UI total was
  59:03 and the raw duration 3542.539 s. At 14:11, raw time was 851.108 s. The countdown
  was visible from 45.009 to 106.002 s into the recording. The clocks were absent in all
  244 countdown samples and in two more samples (500 ms). Wait for stable evidence of
  content, not only for the countdown to disappear. After the break, native seeks to
  18:02 and 15:48 landed at raw 1142.060 and 1008.060 s, an offset of +60.060 s each.
  UI clock updates are coarse. Do not use them directly for subsecond drift correction,
  and do not infer the offset from wall time.
- Seeks across a watched break in both directions, in the same session. Native seeks to
  13:29, 13:53 and 15:55 landed at raw 809.000, 833.000 and 1015.060 s. Neither the
  countdown appeared nor the clocks disappeared. The offset depends on the target
  segment, not on the ads watched since launch. During scrubbing, the UI displays a
  preview of the target before raw time changes. Calibrate with completed seeks, not
  previews.
- Live console in Chrome on Windows. `input[data-testid="scrubber-bar"]` is a range in
  content seconds (maximum 3543). To seek, dispatch a bubbling mousedown, set the native
  HTMLInputElement value, dispatch a bubbling input event, then a mouseup. An input event
  alone did not seek. The targets 975, 810 and 965 landed at raw 1035.060, 810.000 and
  1025.060 s. These tests required no access to React internals. The former pips-wrapper
  ancestor no longer exposed a seek function.
- Playwright test of `src/adapters/peacock/seek.ts` in an isolated world, in Chrome on
  Windows. When `seeked` fired, content positions 975 and 965 corresponded to raw 1035.060
  and 1025.060 s. The UI advanced by 1 s during each paused interval of 1.2 s, while raw
  time stayed fixed. Do not measure drift with the slider alone, and do not start playback
  to correct the UI. See [the live testing guide](live-testing.md).
- Peacock adapter (`src/adapters/peacock/player.ts`), live in an isolated world. Subsecond
  seeks while paused, during playback (corrections under 1 s) and across the watched break
  landed within 0.02 s of the target after 70–381 ms. The adapter reported no false user
  intents.
- Installed extension with two live Peacock windows on one machine and account (historical
  local test). After play, pause and seek from either side, the difference was at most 79 ms
  in 11 readings. The test used scripted controls and local ICE only, without ads.
- Real mouse clicks on native controls were also tested: from either window, while playing
  and paused, several in quick succession, and from both sides at the same time.

## Ad map

Peacock's player downloads a description of each video as `application/vnd.psf+json`.
`src/extension/page.ts` copies the times and durations of its ad breaks. It never changes a
request or response, and it does not pass on addresses. Recorded on 2026-12-22 with two
episodes of a series and one movie:

- `periods[0].events.sgai.opportunities` lists the breaks in content seconds. The ads are in
  `resolved`, or in a separate `ads.json` response about 1 s later. They differ each time the
  video is loaded.
- A break is added to raw time when it plays, and remains there until the video is loaded
  again. The raw start of a break is its content time plus the lengths of all earlier breaks
  that have played. Breaks that were skipped by resuming or seeking are not included. Native
  seeks landed within 1 ms of the calculated position.
- Peacock can omit a listed ad. In one break, 75.075 s of ads were listed but 60.06 s played.
  The countdown shows the seconds until the end of the whole break, which exposes the
  difference when the break starts. It continues while an ad is stalled, so later readings
  are not reliable. A seek to a whole second also reveals the actual length.
- Peacock calculates the start of a break from the listed lengths of the earlier breaks. An
  omitted ad therefore delays all later breaks by its length. After 30.03 s were omitted from
  one break, the next one played at 768.89 instead of 738.863 s of content.
- The scrubber is removed within 40 ms of the start of an ad.
- The countdown appears up to 0.9 s before the raw start of the break.
- If a skip button reaches an unplayed break, the video stops at the ad, and the selected position
  is known only after the ad. The adapter therefore reports the start of the break first and the
  final position after the ad.
- Resuming or seeking past a break leaves it unplayed. A seek back from a later position to 0.33 s
  before or 0.14 to 0.67 s after its start plays its ads. The countdown appears 0.35 to 0.6 s after
  the video lands, and the scrubber remains visible until then. A seek to 1.67 s or more after the
  start does not play them. If the video is paused, the ad starts only when the user presses play.
- A seek to a position less than about 0.92 s before a played break lands at the end of the
  break. A direct change of `currentTime` lands 0.5 s later still.
- A direct change of `currentTime` to a position that is not loaded never completes. A
  scrubber seek loads any position.
- `video.duration` initially includes only the content and the first ad before it. It grows
  as more is loaded. The first seek beyond it landed about 2 to 5 s early, while the scrubber
  displayed the target. This also affects seeks by the user, so the adapter completes them. If
  the video is paused, Peacock then ignores the same second on the scrubber, so the adapter sets the
  raw time or selects a different second.
- Recorded on 2026-12-23 in two windows without a party. After one watched break of about 90 s, a
  scrubber seek past a second break to 57 s before the end played the ad and then never completed.
  This occurred in both windows, one of which was paused during the seek. The video remained at raw 2596.13 and
  2641.13 s with `seeking` set, `readyState` 1 and no buffered range, and the scrubber displayed 0.
  `video.duration` was 2564.27 s before the seek and 2726.52 and 2771.52 s after the ad. Without a
  previously watched break, the same seek completed. Another scrubber seek ended the condition in both
  windows, but the relation between raw time and the scrubber was then inconsistent.

If the map is missing, invalid or contradicts the player, the adapter discards it and measures
positions instead. The player contradicts the map if a countdown matches no listed break, or if
a listed break plays for 3 s with a scrubber and without a countdown.

## Opening an episode without a reload

Recorded on 2026-12-22 in one Chrome window on Windows, with two episodes:

- Peacock navigates within one document. `history.pushState` with the path
  `/watch/playback/vod/_/<id>`, followed by a `popstate` event, opens the episode from the home page
  and from another episode. This works from an isolated world, so a content script requires no access
  to Peacock's router. The router is also available to the page as `legacyBrowseHistory`.
- Each new episode creates a new video element. Playback or an initial ad started within about 2 s,
  with sound and without a user gesture in the document. Chrome can still block automatic
  playback in a profile that has rarely played Peacock.
- An unknown ID displays `[data-testid="playback-error"]` and creates no video. The path does not
  change. Opening a valid episode from this page did not work within 12 s. Opening the home page first
  and then the episode worked in about 2 s.

## Ad breaks and player replacement

`tests/peacock-sim.js`, `tests/party.spec.js` or `tests/wiring.js` covers these
observations, except for the interval between error pages:

- When a seek crosses an unwatched break during playback, raw time jumps to the ad. The
  countdown appears up to about 0.9 s later, while the scrubber displays the target.
- While paused, an ad can wait without a countdown and ignore every control except play.
- The countdown can disappear when 30 s or more of the ad remain.
- After an ad the scrubber displays 0. It can then be wrong by about 17 s until a seek.
- The ±10 s buttons can move the video before the scrubber updates.
- Peacock skips a watched break with a jump in raw time. A seek that lands on the edge of
  a break replays the ad without a countdown. A long seek across several breaks plays only
  the last one.
- After about 10 s without a network connection, Peacock displays `/watch/error`. It
  recovers automatically with a new video element.
- Two windows of one browser and login display an error page about every 10 minutes,
  whether or not they are paired. A single window played for 23 minutes without an error.
- The "Something went wrong" page first pauses the video without a click. **Dismiss**
  returns either to the video or to the episode list.
- One episode has two URLs: `/vod/_/<id>` and `/vod/GMO_…/<id>`.
