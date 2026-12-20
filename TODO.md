# Finger implementation plan

Build a two-person, direct-only Chrome watch party. Both participants open the
same VOD and stream their own copy. No backend, relay, remote code or media
sharing. Test each behavior before checking it off.

## 1. Probe Peacock

- [x] Build an unpacked MV3 diagnostics extension with TypeScript and Vite.
- [x] Separate Peacock selectors from shared HTML video controls and telemetry.
- [x] Record a bounded opt-in timeline, test controls, export locally.
- [x] Exercise the built extension with Playwright and generated WebM media.
- [x] Capture a live trace of seeks, seek-related waiting and an ad break.
      One session: countdown visible ~76 s, same video and continuously
      advancing time. Separate paused reading: raw 1022.14 / 3557.55 vs UI
      932 / 3543 seconds. Do not assume a fixed offset or known pre-roll.
- [x] Check UI clocks across a break and two subsequent seeks. Second trace:
      UI total 59:03, raw duration 3542.539 s. At 14:11 raw was 851.108 s.
      Countdown visible 45.009–106.002 s into recording; clocks absent for
      all 244 countdown samples and two more samples (500 ms). Wait for
      stable content evidence, not just countdown disappearance. After the
      break, native seeks to 18:02 and 15:48 landed at raw 1142.060 and
      1008.060 s (+60.060 s each). UI ticks are coarse; do not use them
      directly for subsecond drift correction or infer offset from wall time.
- [x] Seek across an already watched break in both directions, same session.
      Native seeks: 13:29 → raw 809.000, 13:53 → 833.000, 15:55 → 1015.060.
      No countdown or clock loss. Offset depends on target segment, not ads
      watched since launch. During scrubbing UI time previews a target before
      raw time changes; use completed seeks, not previews, for calibration.
- [x] Live Windows Chrome console: `input[data-testid="scrubber-bar"]` is
      a range in content seconds (max 3543). Dispatch bubbling mousedown,
      set the native HTMLInputElement value, dispatch bubbling input, then
      mouseup. Input alone did not seek. Targets 975, 810, 965 landed at
      raw 1035.060, 810.000, 1025.060 respectively. No React bridge needed
      for these tests; old pips-wrapper ancestor no longer exposed seek.
- [x] Playwright isolated-world test of `src/adapters/peacock-seek.ts` on
      Windows Chrome. At seeked, content 975/965 → raw 1035.060/1025.060.
      UI ticked +1 s during each 1.2 s paused interval, raw stayed fixed.
      Do not use slider alone for drift, or auto-play to fix UI. See `docs/live-testing.md`.
- [x] Peacock Player (`src/adapters/peacock-player.ts`), live in an isolated
      world: subsecond seeks paused, playing (<1 s correction) and across the watched
      break landed within 0.02 s in 70–381 ms; no false user intents.
- [x] Installed extension, two live Peacock windows on one machine and account
      (`scripts/peacock-party.js`): play, pause and seek from either side, gap
      at most 79 ms in 11 readings. Scripted controls, no ads, local ICE only.
- [x] Real mouse clicks on native controls from either window, playing, paused,
      several at once and from both sides at once.
- [ ] Two accounts, two networks.
- [x] More live facts, each covered by `tests/peacock-sim.js` or `party.spec.js`:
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

## 2. Prove direct connectivity

- [x] Pair by clipboard: host exports offer, guest imports and exports answer,
      host imports answer. Wait for complete ICE gathering with a timeout.
- [x] Version and bound compressed bundles, validate before use, reject mismatched
      sessions, roles, expired or malformed input. Share only over trusted chat:
      SDP can disclose addresses. Authenticate the session handshake.
- [x] Native ordered reliable RTCDataChannel, STUN only, no TURN. Verify selected
      ICE pair via stats before displaying Direct P2P. Report RTT, timeout,
      disconnect and re-pair required. Never silently relay.
- [x] Test two Chromium profiles with host candidates, including invalid codes,
      wrong secret, re-pairing, closing the UI and explicit disconnect.
- [x] Two simulated networks behind NAT (`npm run test:network`): connects through
      both routers, survives cuts of 5 to 150 s, fails clearly with symmetric NAT.
      - Chrome deletes a silent address pair after ~20 s and ignores the same
        remote candidate added again. A slightly different one revives it.
      - The answering side's channel can open before its SCTP transport may send;
        sending then kills it. At 200 ms RTT and 5% loss 38 of 120 pairings failed,
        none once it waits.
- [ ] Test two real networks with STUN. Confirm clean failure if NAT prevents
      direct pairing.

## 3. Synchronization engine

- [x] Define DOM-free Player, Transport and clock contracts. Keep raw video
      probes in adapters. Model content ID/time, playback, readiness, ad vs
      content vs unknown, and user actions separately from command effects.
- [x] Deterministic simulated players, clock and transport. Validate versioned,
      size-limited messages and session IDs at boundaries.
- [x] Either peer controls; host serializes intents into revisioned commands.
      Ignore stale operations; newer controls cancel scheduled starts.
- [x] Four-timestamp ping/pong, low-RTT clock offset and jitter estimates,
      shared future play deadline, immediate pause, coordinated seek/readiness
      with timeout, periodic snapshots and sustained drift correction.
- [x] Test concurrent controls, latency, skew, jitter, stale messages, failed
      play, buffering, disconnect and no feedback loops. Aim for <150 ms
      simulated start skew and <250 ms steady drift on good connections.

## 4. Integrate the extension

- [x] Keep selectors and Peacock's time mapping out of the engine. Refuse to
      sync different videos.
- [ ] Register service adapters by URL, once there is a second service.
- [x] Content script runs the engine over the pairing channel. Two packaged
      profiles sync on a fake Peacock page with different ad offsets.
- [x] Tab content runtime owns connection and engine. Disposable popup and
      tab-bound pairing page show status, autoplay errors, resync and disconnect.
- [x] Wait for a stalled video instead of playing on. Start again by itself after
      an outage and when both open the next episode.
- [x] Packaged extension in two profiles, two live Peacock windows, and live on
      two computers on one network.
- [ ] Live Peacock on two networks.

## 5. Ads

- [x] Detect ads by countdown and by where a seek lands; require measured content
      afterwards. Never control ads.
- [x] Hold the other player, remember play/pause and position, resume together.
      Controls used during an ad apply after it.
- [x] Live: shared, one-sided and unequal breaks, natural and by seeking, opening
      ads, ad paused by the viewer.
- Known limits: for up to a second after a seek, a target exactly one earlier
  ad's length past a break looks like content. Landing within a second after a
  watched break can replay its ad silently. Calibrating just before an unwatched
  break can start it early.

## 6. Harden and release

- [x] Status over the video, redacted report, version check, reconnecting.
- About 1 in 4,400 random adapter sessions still fails: a button pressed within
  milliseconds of our own seek, or a landing within a second or so of a break.
- [ ] Navigation/teardown, malformed input,
      long sessions, CI from clean install, packaging and troubleshooting.
- [ ] Later: QR pairing, surviving a page reload (would need the connection to live
      in an offscreen document), second service.
