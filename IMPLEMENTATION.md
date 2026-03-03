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

### 2. Normalized timeline mapping
Raw media times may differ between users because Peacock stream ranges can differ.
To reduce mismatch, the extension sends/uses a normalized position:
- `progress = (currentTime - rangeStart) / (rangeEnd - rangeStart)`

Where range is derived from `video.seekable` when available, else `duration`.

Remote application maps incoming progress onto local range:
- `localTime = localStart + progress * (localEnd - localStart)`

### 3. Host-authoritative snapshots
- Host sends periodic `STATE_SNAPSHOT` updates.
- Guest applies host snapshots for drift correction.
- After remote controls are applied, host immediately sends snapshot to stabilize both ends.

### 4. Ordering and race control
The receiver tracks `lastRemoteSeq` and ignores out-of-order/duplicate packets. This avoids stale events overriding newer control state.

## Ad-State Behavior
The content script infers ad state from seekability characteristics:
- If timeline appears non-seekable for consecutive checks, set local ad state true.
- If seekable again for consecutive checks, set local ad state false.

Lock rule:
- `adLocked = localAdState || remoteAdState`

When locked:
- Do not apply remote playback controls.
- Do not send local playback controls.

This prevents cross-control while either user is likely in an ad segment.

## Idle Expiry
Sessions auto-expire after 20 minutes of inactivity.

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
