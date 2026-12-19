# Finger implementation plan

Build a two-person, direct-only Chrome watch party. Both participants open the
same VOD and stream their own copy. No backend, relay, remote code or media
sharing. Test each behavior before checking it off. Live Peacock checks can
wait for a supported device; phase 2 is independent of them.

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
      Do not use slider alone for drift, or auto-play to fix UI. See HANDOFF.md.
- [x] Peacock Player (`src/adapters/peacock-player.ts`), live in an isolated
      world: subsecond seeks paused, playing (<1 s correction) and across the watched
      break landed within 0.02 s in 70–381 ms; no false user intents.
- [x] Installed extension, two live Peacock windows on one machine and account
      (`scripts/peacock-party.js`): play, pause and seek from either side, gap
      at most 79 ms in 11 readings. Scripted controls, no ads, local ICE only.
- [ ] Repeat with real clicks on native controls, two accounts, two networks.
- [ ] Check standalone buffering outside of seeks.
- [ ] Verify raw time vs content position, element replacement, seek persistence,
      countdown/spinner reliability and whether any internal API is needed.
      Avoid React internals unless real evidence rules out standard APIs.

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

## 4. Playground

- [ ] Two timestamped real videos, simulated or real networking, latency and
      buffering controls, independent ads, drift and revision log. Automate
      normal and unequal-ad scenarios in Playwright.

## 5. Integrate the extension

- [ ] Register service adapters by URL. Keep selectors and service-specific
      time mapping out of the engine. Guard against mismatched content.
- [x] Content script runs the engine over the pairing channel. Two packaged
      profiles sync on a fake Peacock page with different ad offsets.
- [ ] Tab content runtime owns connection and engine. Disposable popup and
      tab-bound pairing page show status, autoplay errors, resync and disconnect.
- [ ] Test the packaged extension in two profiles and live Peacock on two networks.

## 6. Ads

- [ ] Validate detector using live traces; require stable content after ads.
- [ ] CONTENT → AD HOLD → RESYNC. Never control ads. Hold content, remember
      desired state and stable content anchor, wait for both ready, then resume
      without retriggering breaks. Reject stale epochs; timeout visibly.
- [ ] Test unequal, single-sided and consecutive ads, flicker, disconnect and
      timeout. Verify a real break before claiming support.

## 7. Harden and release

- [ ] Navigation/teardown, bounded redacted diagnostics, malformed input,
      long sessions, CI from clean install, packaging and troubleshooting.
- [ ] Later: QR pairing, reconnection, episode changes, second service.
