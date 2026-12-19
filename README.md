# Finger

See [HANDOFF.md](HANDOFF.md) for live test automation and project status.

A direct, two-person watch party extension for Peacock. Open the same video on
both sides, pair, and play, pause and seek from either. Sync stops at ads; press
**Resync** once both are back in the show. Not yet tested with two live Peacock
players. See [TODO.md](TODO.md).

## Try the probe on Windows or macOS

1. Copy `dist/` from a build, or extract `finger.zip`. No developer tools are
   needed on the playback machine. Open `chrome://extensions`, enable Developer
   mode, click **Load unpacked**, and select the folder containing `manifest.json`.
2. Open or reload Peacock at `https://www.peacocktv.com/` and play a VOD.
3. Open Finger and **Start recording**. Closing the popup is fine. Try native
   controls and Finger's pause, +10 s and play buttons on content. Note whether
   the position sticks. Let any ad run untouched. Countdown and spinner are
   unverified DOM signals, not reliable ad classifications.
4. After playback resumes, **Stop recording** and **Export**. Save before
   reloading, closing the tab or starting another trace. For long sessions,
   capture a separate trace around an ad break.

The tab keeps the latest 2,400 entries in memory (250 ms samples plus media
changes and events, roughly 9 minutes). Export contains relative timing, video
state, element generation, boolean signals and up to six clock strings from
player controls or sliders per sample. These can include previews or hidden
times; they are not confirmed content positions. No surrounding text, URLs, account
information or media are included. Review the JSON before sharing. If the page lacks a
matching player, report that too.

## Test a direct connection

No working video or login is needed for this check. Load the extension on two
machines (or separate Chrome profiles) and open `https://www.peacocktv.com/`
in each. In Finger, click **Direct pairing test** on both sides. For a same-machine
test, check **Local test only** on both sides before starting to skip STUN.

1. Host clicks **Create invitation**, then **Copy code** and sends it privately.
2. Guest pastes the invitation, clicks **Join**, and sends the answer back.
3. Host pastes the answer and clicks **Connect**. Both sides should show
   **Direct P2P**, the selected ICE candidate types, and a round-trip time.

You can close the pairing page; reopen it from the same Peacock tab to see
status or disconnect. Reloading or closing the Peacock tab ends the connection.
If pairing fails, start over on both sides. Some NAT/firewall combinations
won't work directly. There is no TURN server or application relay.

Codes expire after ten minutes. They contain connection credentials, a session
secret and potentially IP addresses. Only exchange codes in an authenticated
private chat. The handshake checks possession of the codes, not the identity of
the person sending them. Google STUN (`stun.l.google.com:19302`) sees network
addresses during discovery unless local mode is selected. The encrypted data
channel carries the handshake, round-trip probes, and sync messages (playback
position, controls and the video's URL path). No pairing
codes or addresses are included in the player trace.

## Run the synchronization simulations

`npm run test:sync` runs the isolated engine with Node 24. No browser, account,
network, or live player is involved. The extension runs the same engine.

`src/sync/contracts.ts` defines the player, clock and transport boundaries.
The host orders commands from either participant. Players prepare at a shared
content position and start against a host-clock deadline after both are ready.
The guest measures clock offset and checks drift every two seconds. If a local
seek fails to correct drift, both players stop and restart together. An ad or
unknown player state stops this version of the engine; ad recovery is still pending.

`tests/simulation.js` supplies deterministic time, network delays and video
state. `tests/sync.js` covers normal controls, races, buffering, timing,
invalid messages and failures, including 100 seeded sequences of rapid inputs.

## Develop on Linux

Use Node 24, npm and FFmpeg with libvpx. From the repository root:

```sh
npm ci
npx playwright install chromium
npm test
```

With system Chromium, skip the browser download and run
`CHROMIUM=/usr/bin/chromium npm test`. The suite builds `dist/`, intercepts the Peacock URL
locally and tests generated video plus host-only WebRTC in two fresh profiles.
It opens the popup document in a separate tab targeting the fixture; it does
not log in or test DRM. Screenshots are in `test-results/`.

`npm run build` alone creates the unpacked extension. To transfer it:

```sh
(cd dist && zip -r ../finger.zip .)
```
