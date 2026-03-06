# Implementation

## What This App Does
Finger is a Chrome extension (MV3) for Peacock watch-sync between two users. One user creates a 6-character room code, the other joins with that code, and playback actions (`play`, `pause`, `seek`) are synchronized between both Peacock tabs.

The extension is Peacock-only and uses peer-to-peer transport (PeerJS over WebRTC data channels).

## High-Level Architecture
- `manifest.json`
  - Registers a popup UI and a Peacock content script.
  - Injects `vendor/peerjs.min.js` and `content.js` on `*.peacocktv.com`.
- `popup/popup.html`, `popup/popup.css`, `popup/popup.js`
  - Extension UI for creating/joining/leaving rooms.
  - Sends commands to the active Peacock tab content script.
- `content.js`
  - Core runtime for session management, peer connection, playback sync, and ad-state handling.
- `vendor/peerjs.min.js`
  - Vendored PeerJS client library used by the content script.

## Session and Networking Flow
1. Host clicks `Create Room` in popup.
2. Content script creates a PeerJS host peer with id `finger-<CODE>`.
3. Guest enters code and connects to that peer id.
4. Both sides exchange structured packets over data channel:
   - `CONTROL_PLAY`, `CONTROL_PAUSE`, `CONTROL_SEEK`
   - `STATE_SNAPSHOT`
   - `AD_STATE`
   - `PING` / `PONG`

Each packet includes:
- `roomCode`
- `senderRole` (`host`/`guest`)
- `seq` (monotonic sender sequence)
- `sentAt`
- `kind`
- `data`

## Playback Sync Model
### 1. Local capture
The content script binds to the active Peacock `<video>` element and listens to:
- `play`
- `pause`
- `seeking` (debounced)

It also injects a page-bridge script (`peacock_injected.js`) that reads Peacock internal player state (`playbackPosition`, `playerState`) from React internals and supports internal seek calls.

### 2. Latency-aware host play deferral
To reduce perceived host/guest start skew:
- Host continuously measures network RTT using `PING`/`PONG`.
- Host computes auto delay approximately as:
  - `delayMs ~= (RTT / 2) + safetyBuffer`
  - clamped to configured min/max bounds.
- On host `play` intent (when connected):
  - Host pauses immediately.
  - Host sends `CONTROL_PLAY` with `baseTimeSec` and `executeAtMs`.
  - Host waits `delayMs`, then starts playback.
- Guest uses host `CONTROL_PLAY` scheduling info and starts at/after `executeAtMs` with catch-up seek if late.

Pause/seek remain immediate (no added compensation delay).

### 3. Raw timeline mapping
Sync payloads use raw playback time:
- `time = video.currentTime`

Remote application seeks directly to target time when needed.

### 4. Host-authoritative snapshots
- Host sends periodic `STATE_SNAPSHOT` updates.
- Snapshot payload includes:
  - `lastKnownTime`
  - `lastKnownTimeUpdatedAt`
  - `state` (`playing`/`paused`/`loading`)
- Guest continuously reconciles against host authoritative state and seeks to predicted host time when drift exceeds threshold.
- After remote controls are applied, host immediately sends snapshot to stabilize both ends.

### 5. Ordering and race control
The receiver tracks `lastRemoteSeq` and ignores out-of-order/duplicate packets. This avoids stale events overriding newer control state.

The runtime also tracks pending scheduled play starts and cancels them on:
- pause/seek
- ad lock activation
- disconnect/session reset

## Ad-State Behavior
The content script follows Teleparty-style Peacock ad detection:
- Check Peacock countdown visibility via `[data-testid="countdown"]`.
- If visible, set local ad state true.
- If hidden, set local ad state false and immediately send a sync snapshot.

Lock rule:
- `adLocked = localAdState || remoteAdState`

When locked:
- Do not apply remote playback controls.
- Do not send local playback controls.

This prevents cross-control while either user is likely in an ad segment.

## Idle Expiry
Sessions auto-expire after 20 minutes of inactivity.

## Popup Status Signals
`GET_STATUS` now includes latency/session diagnostics used by the popup:
- `latencyRttMs`
- `latencyDelayMs`
- `latencyReady`
- `pendingPlayStartAtMs`

## Current Scope and Constraints
- Browser: Chrome (MV3)
- Site: Peacock only
- Room size: 2 users
- Auth: none (anyone with code can join)

## Notes for Future Work
Potential improvements:
- More robust ad detection via Peacock-specific DOM/state signals.
- Explicit ad-exit resync handshake with deterministic unlock behavior.
- Better diagnostics in popup (connection quality, current sync delta, ad lock reason).
