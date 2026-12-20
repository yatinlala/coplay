# Coplay implementation plan

Build a two-person, direct-first Chrome watch party. Both participants open the
same VOD and stream their own copy. No signaling backend, remote code or media
sharing. Test each behavior before checking it off.

## 1. Probe Peacock

- [x] Build an unpacked MV3 diagnostics extension with TypeScript and Vite.
- [x] Separate Peacock selectors from shared HTML video controls and telemetry.
- [x] Record a bounded opt-in timeline, test controls, export locally.
- [x] Exercise the built extension with Playwright and generated WebM media.
- [x] Record native seeks, watched and unwatched breaks, and player replacement.
      See [Peacock measurements](peacock.md) and [live testing](live-testing.md).

## 2. Prove direct connectivity

- [x] Pair by clipboard: host exports offer, guest imports and exports answer,
      host imports answer. Wait for complete ICE gathering with a timeout.
- [x] Version and bound compressed bundles, validate before use, reject mismatched
      sessions, roles, expired or malformed input. Share only over trusted chat:
      SDP can disclose addresses. Authenticate the session handshake.
- [x] Native ordered reliable RTCDataChannel, STUN by default, optional user-configured TURN. Verify selected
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
- [x] Each party owns its connection, startup, player and engine. Disposable popup and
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
