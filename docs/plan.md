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
- [x] Live: shared, one-sided and unequal breaks, natural and by seeking, opening
      ads, ad paused by the viewer.
- Known limits: for up to a second after a seek, a target exactly one earlier
  ad's length past a break looks like content. Landing within a second after a
  watched break can replay its ad silently. Calibrating just before an unwatched
  break can start it early.

## 6. Hardening and release

- [x] Status over the video, redacted report, version check, reconnecting.
- About 1 in 4,400 random adapter sessions still fails: a button pressed within
  milliseconds of our own seek, or a landing within a second or so of a break.
- [ ] Navigation/teardown, malformed input,
      long sessions, CI from clean install, packaging and troubleshooting.
- [ ] Later: QR pairing, surviving a page reload (would need the connection to live
      in an offscreen document), second service.
