# Finger rewrite plan

Build a Chrome MV3 extension that synchronizes two Peacock players. The peers start on the same video. All playback messages must travel over a direct WebRTC data channel: there is no deployed signaling server, relay, PeerJS, or TURN fallback.

## Rules for implementation agents

- Read this whole file before working. Implement the first unchecked top-level step unless instructed otherwise.
- Keep networking, synchronization policy, clocks, Peacock DOM access, and UI behind separate interfaces.
- Add tests with each behavior. Do not mark a step complete until its acceptance checks pass.
- Preserve direct-only operation: public STUN is allowed for address discovery; TURN and application relays are not.
- Update this file as decisions are validated. Keep commits scoped to one top-level step.

## Fixed product decisions

- Chrome MV3, two participants, host-authoritative session; either participant may control playback.
- Pair manually: host exports a complete WebRTC offer, guest imports it and exports an answer, host imports the answer.
- Clipboard text is the reliable baseline. QR encode/scan is an additional representation of the same payload.
- WebRTC uses a reliable ordered `RTCDataChannel`, DTLS encryption, STUN-only ICE, and no trickle after export.
- If no direct ICE path exists, fail clearly rather than relay. A lost connection may require a fresh offer/answer exchange.
- During an ad, let that participant's ad run, pause a participant still on content, then barrier-resync after both return to content.

## Target layout and stack

```text
apps/
  extension/             WXT + vanilla TypeScript MV3 extension
  harness/               Vite browser app with two simulated players
packages/
  protocol/              wire messages, pairing bundle codec, validation
  sync-core/             pure host/guest state machine
  webrtc-transport/      native RTCPeerConnection adapter
  testkit/               fake clock/player/transport/ad detector
```

Use npm workspaces, strict TypeScript, Vitest, Playwright, ESLint/Prettier, and a checked-in lockfile. Prefer small dependencies. Runtime-validate all clipboard and network input (for example with Zod). `sync-core` must not import DOM, Chrome, or WebRTC APIs.

---

## 1. Scaffold the workspace and contracts

- [ ] Create the workspace, shared TypeScript/lint/test configuration, scripts for `build`, `typecheck`, `lint`, `test`, and `test:e2e`.
- [ ] Define interfaces in `sync-core`: `Player`, `Transport`, `Clock`, `Scheduler`, `AdDetector`, status/events, and unsubscribe types.
- [ ] Define protocol version 1 as a discriminated union with runtime schemas:
  - handshake/hello and protocol rejection
  - heartbeat
  - four-timestamp clock ping/pong and clock report
  - guest playback intent
  - host canonical command and authoritative snapshot
  - ad status, hold, content-ready, resync-ready
- [ ] Every channel envelope includes `version`, cryptographically random `sessionId`, `senderId`, `messageId`, and kind. Canonical host messages also include a monotonically increasing `revision`.
- [ ] Implement deterministic fake clock/scheduler, player, ad detector, and paired in-memory transport in `testkit`.

Acceptance:

- [ ] Fresh install plus `npm run build && npm run typecheck && npm test` succeeds.
- [ ] Protocol tests reject malformed, unknown-version, wrong-session, and oversized messages.
- [ ] Core packages have no browser globals.

## 2. Implement normal playback synchronization as a pure state machine

- [ ] Implement explicit host and guest states; do not use module globals or arbitrary suppression sleeps.
- [ ] Host serializes all intents. Guest controls send an intent; host emits the canonical operation. Host controls use the same canonical path.
- [ ] Assign each canonical operation a revision and operation ID. Duplicate/stale messages are harmless. A newer pause/seek/ad hold cancels an older scheduled play.
- [ ] Clock synchronization: guest sends `t0`; host returns receive/send times `t1`/`t2`; guest records `t3`. Estimate host-minus-guest offset as `((t1-t0) + (t2-t3))/2` and RTT as `(t3-t0) - (t2-t1)`. Keep low-RTT EWMA samples and report quality to the host.
- [ ] Play: pause an observed local play while connected, canonicalize it, and schedule both players against a future host-clock deadline translated by the guest's offset. Choose lead time from measured RTT/jitter with bounded defaults.
- [ ] Pause: canonicalize immediately and cancel pending starts.
- [ ] Seek: debounce scrubbing; host broadcasts seek/prepare, each peer seeks and reports ready, then host schedules resume only if playback was meant to continue. Include a bounded timeout and visible degraded status.
- [ ] Host sends a snapshot after transitions and about every 2 seconds. Guest predicts host content time and corrects only meaningful drift; thresholds are constants and tested.
- [ ] Player adapters suppress only the expected programmatic events for an operation, with bounded cleanup; never rely on one global `remoteApplyInProgress` flag.

Acceptance tests with fake clocks/transports:

- [ ] Host and guest play/pause/seek, simultaneous intents, duplication, reordering, latency/jitter, and clocks skewed by at least five minutes.
- [ ] No feedback loops; stale snapshots cannot undo newer controls.
- [ ] Simulated starts are within 150 ms and steady playback converges within the configured drift bound.

## 3. Implement coordinated ad handling in `sync-core`

- [ ] Add room phases `CONTENT`, `AD_HOLD`, and `RESYNC`, each with an epoch/revision.
- [ ] On either peer's ad-enter report, host captures desired post-ad state and a last-known stable content anchor, then broadcasts `AD_HOLD`.
- [ ] A peer currently rendering an ad must not be paused, sought, or receive normal controls. A peer still rendering content pauses and immediately reports content-ready.
- [ ] Require ad exit plus a stable content signal before reporting content-ready. When both are ready, seek both to the host-selected content anchor, wait for resync-ready, then use the normal shared-deadline resume if desired.
- [ ] Ignore controls and snapshots from the wrong ad epoch. Add timeout/error state and a manual `force resync` action; never remain silently locked forever.

Acceptance tests:

- [ ] Host-only ad, guest-only ad, both ads, unequal lengths, back-to-back ads, detector flicker, disconnect during ad, and one peer timing out.
- [ ] Ads continue locally, content waits, and both peers return to the same content position/state.

## 4. Build manual signaling and native WebRTC transport

- [ ] Implement pairing bundle schema `{version, sessionId, secret, role, createdAt, description}`. Generate IDs/secrets with Web Crypto.
- [ ] After `setLocalDescription`, wait for ICE gathering `complete` (with explicit timeout) so SDP contains candidates. Host creates the ordered reliable data channel; guest receives it.
- [ ] Encode as `FINGER1:<base64url(deflate(JSON))>` with checksum and strict decoded-size limits. Clipboard round trips must be deterministic and give actionable errors for truncation, role mismatch, expiry, or bad checksum.
- [ ] Configure documented public STUN endpoints only. Do not configure TURN. Inspect `getStats()` after connection, report the selected candidate types, and reject/close any selected pair containing `relay`.
- [ ] Perform an application handshake over the channel using the bundle session ID/secret before exposing `connected` to the sync engine.
- [ ] Add connection-state handling, heartbeat timeout, clean close, and a clear `re-pair required` terminal state. On partition, tell the engine to pause safely.
- [ ] Satisfy the same transport contract tests with both in-memory and real local WebRTC transports.

Acceptance:

- [ ] Two browser contexts on one machine connect by programmatically transferring exported offer/answer strings.
- [ ] Playback protocol messages cross only the data channel; selected ICE candidates are asserted non-relay.
- [ ] Pairing codec and transport have no dependency on extension UI or Peacock.

## 5. Build the interactive two-player harness

- [ ] Render host and guest fake players side by side, using the real `sync-core` and selectable in-memory or WebRTC transport.
- [ ] Controls: play/pause/seek, trigger/end ad independently, alter clock offset, latency, jitter, loss/duplication/reordering, disconnect, and reconnect.
- [ ] Show phase, revision, scheduled operation, drift, clock estimate, ad epoch, connection candidate type, and a bounded structured event log.
- [ ] Add scenario buttons for the important normal-play and ad cases.

Acceptance:

- [ ] `npm run dev:harness` provides a repeatable one-machine debugging workflow.
- [ ] Automated harness tests cover one normal session and unequal ad breaks.

## 6. Build the MV3 extension and pairing UX

- [ ] Content runtime in the selected Peacock tab owns `RTCPeerConnection`, player/ad adapters, and `sync-core`; popup/pairing pages are disposable controllers only.
- [ ] Popup detects an eligible active Peacock tab and offers create, join, status, diagnostics, force-resync, disconnect, and re-pair actions.
- [ ] Open a dedicated persistent extension pairing page tied to a tab ID. Implement the three-step offer/answer flow with copy, paste, validation, progress, cancel, and retry.
- [ ] Display a warning that pairing data may contain public/local IP information and should only be shared with the friend.
- [ ] Display `Direct P2P` only after stats verify a host/server-reflexive candidate pair. Clearly explain NAT/firewall failure and that no relay fallback exists.
- [ ] Add QR output and camera scanning. If a compressed bundle exceeds safe single-QR capacity, split it into versioned, checksummed, numbered frames and reassemble out of order. Camera permission is requested only on explicit scan action; clipboard always remains available.
- [ ] Keep all Chrome messaging typed and validate messages at each context boundary.

Acceptance:

- [ ] Unpacked extension pairs two Chrome profiles/tabs on one machine by clipboard.
- [ ] Pairing page can close after connection without ending the session; closing/reloading the Peacock tab does end it clearly.
- [ ] QR tests cover one-frame, multi-frame, missing-frame, duplicate-frame, and corrupt-frame cases.

## 7. Implement and validate the Peacock adapter

- [ ] First add an opt-in diagnostics mode that records a bounded, redacted timeline of video elements, ready state, current time, duration, play/pause/seeking events, and candidate ad DOM signals. Do not record account data or video titles.
- [ ] Capture traces on current Peacock before choosing selectors. Document whether the same `<video>` and timeline survive ads.
- [ ] Implement the baseline adapter with standard `HTMLMediaElement` APIs and robust rebinding when Peacock replaces the video element.
- [ ] Implement a composite ad detector from validated current signals. Enter quickly; require approximately 1.5 seconds of stable content evidence to exit. Report signal source/confidence for diagnostics.
- [ ] Keep any required Peacock internal/main-world bridge tiny, nonce-scoped, runtime-validated, and behind an adapter. Do not couple core logic to React fiber structure.
- [ ] Detect autoplay/play promise rejection and show a user action instead of pretending synchronization succeeded.

Acceptance:

- [ ] Fixture tests cover video replacement, buffering, seek completion, denied play, countdown visibility changes, and ad/content timeline transitions.
- [ ] Manual Peacock smoke test confirms play, pause, seek, guest controls, one ad break, and post-ad resync in two Chrome profiles.

## 8. End-to-end tests, observability, and release hardening

- [ ] Playwright launches two persistent Chromium profiles with the extension and a Peacock-like fixture page, transfers pairing bundles automatically, and runs normal/ad scenarios.
- [ ] Add structured ring-buffer diagnostics export containing protocol/connection/player/ad transitions but no SDP, secrets, IP addresses, or browsing/account metadata.
- [ ] Test malformed peer traffic, huge payloads, wrong secrets/sessions, second-peer attempts, connection loss, rapid controls, scheduled-operation cancellation, and extension context teardown.
- [ ] Add CI for install, formatting, lint, typecheck, unit tests, build, and deterministic browser tests. Tests must not depend on public STUN or Peacock credentials.
- [ ] Document local development, loading the unpacked extension, two-profile testing, manual pairing, privacy properties, direct-connect limitations, and troubleshooting.

Release gate:

- [ ] All automated checks pass from a clean clone.
- [ ] No PeerJS, WebSocket relay, signaling backend, TURN URL, or remote executable code ships.
- [ ] Real two-network smoke test verifies a non-relay candidate pair and acceptable play/seek/ad behavior.
