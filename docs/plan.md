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
- Known limitation with an ad map: about 1 in 1,600 random adapter sessions reports a wrong position.
  Peacock must omit a listed ad, the user must scrub away before the countdown appears, and must then
  use the ±10 s buttons. The next scrubber seek corrects the position. On live Peacock, the scrubber
  disappeared within 40 ms, so this sequence may be impossible.
- Known limitations without an ad map: for up to a second after a seek, a target that is past a break
  by exactly the length of an earlier ad cannot be distinguished from content. A seek that lands
  within a second after a watched break can replay its ad without a countdown. Calibration immediately
  before an unwatched break can start the break early.

## 6. Hardening and release

- [x] Display the status over the video, provide redacted reports, check versions and reconnect.
- Known defect without an ad map: about 1 in 4,400 random adapter sessions fails, because a button
  is pressed within milliseconds of a commanded seek or a seek lands within about a second of a
  break.
- Known defects with an ad map, observed only in the simulator: the position can be up to 0.9 s off
  immediately after an unplayed break. A play press can be lost while the adapter replaces a
  discarded map. If a user cancels an ad before its countdown appears and Peacock omitted one of its
  ads, positions stay wrong until the next seek. If the video is paused within about 0.05 s
  of the start of an unplayed break, the adapter can report an ad until someone presses play (random
  session 12866).
- To verify on live Peacock: a seek back to the start of an unplayed break does not play its ads. The
  simulator assumes this.
- [x] Run a party between two windows on live Peacock, across two ad breaks and with competing seeks.
      The median difference between the positions was 11 ms. Both windows ran on one computer.
- [ ] Complete tests for navigation, teardown, malformed input and long sessions. Run CI from a clean
      installation. Complete packaging and the troubleshooting guide.
- [ ] Later: pairing with QR codes, support for page reloads, which would require an offscreen document
      to own the connection, and a second service.
