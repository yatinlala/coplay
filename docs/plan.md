# Coplay implementation plan

The goal is a two-person Chrome watch party that connects directly by default. Both
participants open the same video on demand and stream their own copy. Coplay uses no signaling
server, remote code or media sharing. Test each behavior before marking it as complete.

## 1. Investigate Peacock

- [x] Build an unpacked MV3 diagnostics extension with TypeScript and Vite.
- [x] Separate Peacock selectors from shared HTML video controls and telemetry.
- [x] Record a bounded timeline on request, test controls and export the data locally.
- [x] Test the built extension with Playwright and generated WebM media.
- [x] Record native seeks, watched and unwatched breaks, and player replacement. See
      [the player observations](peacock.md) and [the live testing guide](live-testing.md).

## 2. Verify direct connectivity

- [x] Pair through the clipboard: the host exports an offer, the guest imports it and exports an
      answer, and the host imports the answer. Wait for ICE gathering to complete, with a timeout.
- [x] Version compressed codes, limit their size and validate them before use. Reject mismatched
      sessions and roles, and expired or malformed input. Share codes only in a trusted chat,
      because SDP can disclose addresses. Authenticate the session handshake.
- [x] Use a native ordered and reliable RTCDataChannel with STUN by default and TURN as an option
      that the user configures. Verify the selected ICE pair before displaying "Direct P2P".
      Report the round-trip time, timeouts, disconnects and the need to pair again. Never use a
      relay without notice.
- [x] Test two Chromium profiles with host candidates, including invalid codes, an incorrect
      secret, repeated pairing, closing the UI and an explicit disconnect.
- [x] Test two simulated networks behind NAT (`npm run test:network`). The browsers connect through
      both routers, recover from interruptions of 5 to 150 s, and report a clear error with
      symmetric NAT.
      - Chrome deletes an address pair after about 20 s of silence and ignores the same remote
        candidate when it is added again. A slightly modified candidate restores the connection.
      - The answering side's channel can open before its SCTP transport is ready to send. Sending
        at that time closes the channel. At a 200 ms round-trip time and 5% packet loss, 38 of
        120 pairings failed. None failed after the code was changed to wait.
- [ ] Test two real networks with STUN. Confirm that a clear error appears if NAT prevents direct
      pairing.

## 3. Synchronization engine

- [x] Define Player, Transport and Clock contracts without DOM dependencies. Keep raw video access
      in the adapters. Model content ID, time, playback, readiness, phase (ad, content or unknown)
      and user actions separately from the effects of commands.
- [x] Simulate players, the clock and the transport deterministically. Validate versions, message
      sizes and session IDs at the boundaries.
- [x] Allow either person to control playback. The host orders intents as revisioned commands.
      Ignore stale operations. Newer controls cancel scheduled starts.
- [x] Estimate the clock offset and jitter with four-timestamp pings that favor low round-trip
      times. Implement shared start deadlines, immediate pause, coordinated seeks with a readiness
      timeout, periodic snapshots and correction of sustained drift.
- [x] Test concurrent controls, latency, clock skew, jitter, stale messages, failed playback,
      buffering, disconnects and the absence of feedback loops. The targets are a simulated start
      difference below 150 ms and a steady drift below 250 ms on good connections.

## 4. Extension integration

- [x] Keep selectors and Peacock's time mapping out of the engine. Refuse to synchronize different
      videos.
- [ ] Register service adapters by URL when a second service is added.
- [x] Run the engine in the content script over the pairing channel. Two packaged profiles
      synchronize on a simulated Peacock page with different ad offsets.
- [x] Give each party exclusive ownership of its connection, startup, player and engine. The popup
      and the pairing page can be closed at any time. They display the status and autoplay errors,
      and provide the Resync and Disconnect controls.
- [x] Wait for a stalled video instead of continuing playback. Restart automatically after an outage
      and when both people open the next episode.
- [x] Test the packaged extension in two profiles, in two live Peacock windows, and live on two
      computers on one network.
- [ ] Test live Peacock on two networks.

## 5. Ads

- [x] Detect ads by their countdown and by the position at which a seek lands. Require measured
      content afterwards. Never control ads.
- [x] Pause the other player, retain the play or pause state and the position, and resume together.
      Controls used during an ad apply after it.
- [x] Test live: shared, one-sided and unequal breaks, reached by playback and by seeking, initial
      ads, and an ad paused by the viewer.
- [x] Calculate positions and detect ads from Peacock's ad map. See
      [the observations](peacock.md#ad-map).
- Known defects are listed in [section 7](#known-adapter-defects).

## 6. Hardening and release

- [x] Display the status over the video, provide redacted reports, check versions and reconnect.
- [x] Run a party between two windows on live Peacock, across two ad breaks and with competing seeks.
      The median difference between the positions was about 10 ms. Both windows ran on one
      computer.
- [x] Run CI from a clean installation. Test malformed input (`tests/fuzz.js`) and the release of
      resources after teardown (`npm run sim`, `npm run soak`).
- [ ] Complete tests for navigation and sessions of several hours. Complete packaging and the
      troubleshooting guide.
- [ ] Later: pairing with QR codes and a second service.

## 7. Reliability

Complete these steps in order. Steps 1 to 4 come before the features in section 8. Move the connection
out of the tab between steps 1 and 2, because it changes what the simulations must cover.

1. [x] Exclude replies delayed by an outage from the round-trip time and jitter. The engine
       tolerated a drift of 0.3 to 0.9 s for about 20 s after an outage. The random sessions now
       include outages and compare the result with the controls that the host accepted.
2. [ ] Generate every engine session before it runs, so that failures can be reduced as in
       `tests/sim/scenario.js`. Add resyncs, player replacement and episode changes.
3. [ ] Check the safety properties of [the correctness contract](correctness.md) after every event
       instead of only at the end. Test the engine with deliberate defects. In a sample of 94, 34
       were not detected, including one that accepts stale pauses. Add a test for each, or record
       why it has no effect.
4. [ ] Run new seeds every night in CI, together with `npm run test:network` and `WILD=1`. The
       current workflow repeats the same seeds and runs neither.
5. [ ] Fix the adapter defects below.
6. [ ] Test two real home networks. Replay recorded Peacock traces against `tests/peacock-sim.js`
       to find differences between the simulator and the live player.

### Known adapter defects

Measured in the simulator on 2026-12-22. The rates do not apply to live Peacock.

- With an ad map, 6,000 random sessions (seeds 10000 to 15999) passed. This range includes session
  12866, which was previously listed as a failure.
- With an ad map, 54 of 3,000 longer sessions (`WILD=1`, seeds 10000 to 12999) failed. Most either
  missed a button seek or reported a seek that did not occur. Six reported a wrong position,
  usually by the length of a 5 or 10 s ad, for example 10508 and 12942. Five never recovered, for
  example 10769 and 12751.
- With an ad map, a break whose listed length is wrong by less than about 2 s is accepted, because
  the countdown is only accurate to about 1.5 s. Positions after it stay wrong by the difference
  while both sides display "In sync". `SIM_SEED=6007 SIM_COUNT=1 npm run sim` reproduces this with
  47 s listed and 45.045 s played.
- Without an ad map, 5 of 8,000 random sessions (seeds 10000 to 17999) failed: 12320, 14847, 15208,
  15502 and 15733. In 15502 the adapter reported content during an ad, which permits the engine to
  control the ad.
- Without an ad map, a target that is past a break by exactly the length of an earlier ad cannot be
  distinguished from content for up to a second after a seek. A seek that lands within a second
  after a watched break can replay its ad without a countdown. Calibration immediately before an
  unwatched break can start the break early.
- Not reproduced in these runs: a play press that is lost while the adapter replaces a discarded map.

### Keep the party when the page reloads

Reloading the Peacock tab currently closes the connection, and both people must pair again. The
connection belongs to the content script, whose lifetime ends with the page.

A test extension kept a WebRTC connection in an offscreen document on 2026-12-22, in local Chromium
with a simulated page. The connection stayed open through three reloads, a full navigation and 45 s
without any Peacock tab. Its 50 ms timer was never delayed by more than a few milliseconds.

- [ ] Move `Peer` and the state of the party (role, episode, last committed play or pause state and
      position) to an offscreen document. This requires the `offscreen` permission and a service worker.
- [ ] Keep the player adapter and the sync engine in the tab, close to the video. After a reload, the
      new content script connects to the offscreen document and starts a new run, as a resync does now.
- [ ] Pause the other player while the page reloads, then restore the last committed state. A committed
      pause must survive the reload.
- [ ] Permit only one Peacock tab to control the party. End the party four minutes after its tab is
      closed, or when someone selects Disconnect.
- [ ] Extend the correctness contract and the wiring simulation with reloads at any time, including
      during pairing, an ad, a seek and an outage. Test reloads in the packaged extension and on live
      Peacock.
- Limits: closing Chrome, reloading the extension, computer sleep and a change of network still
  require new codes, because there is no server through which to exchange new addresses.

## 8. Features

### Open an episode for everyone

When either person opens an episode, it opens for the other person as well, so that both no longer
have to find it first. The host orders concurrent requests like other intents. Pairing must also work
before either person has opened an episode.

- [x] Determine on live Peacock how to open an episode without reloading the page. A history change
      from the content script is sufficient. See
      [the observations](peacock.md#opening-an-episode-without-a-reload).
- [ ] Reproduce this navigation in `tests/peacock-sim.js`, including the error page that requires a
      return to the home page.
- [ ] Test that a connection persists while the other side opens an episode, with two paired windows on
      live Peacock.
- [ ] Send only the episode ID, validate it at the boundary, and construct the address locally. Never
      navigate to an address that the other side sent, and never record the ID in reports.
- [ ] Handle an episode that is unavailable to one account, a profile prompt, and automatic playback
      of the next episode on both sides. Opening an episode must not cause the other side to send the
      same request back.
- [ ] Add these properties to the correctness contract and test them with random sessions before live
      Peacock: both sides reach the last accepted episode, no command for one episode reaches another,
      requests do not repeat, and concurrent requests, outages and failed navigation either converge or
      display an error.

### More than two people

- [ ] Keep one host that orders all controls, with one connection to each guest. Track readiness, ads,
      clock offset and message order separately for each guest.
- [ ] Decide whether everyone waits for a slow or disconnected guest, what happens when the host
      leaves, and whether exchanging codes with each guest is acceptable without a server.
- [ ] Extend the correctness contract and the simulations to any number of guests first. With one
      guest, the behavior must not change.

### Emoji reactions

- [ ] Send reactions outside the sync engine. Validate them against a fixed set, limit their rate and
      discard them during an outage, so that they cannot affect playback.
