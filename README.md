# Coplay

A direct-first, two-person watch party extension for Peacock. Each person streams from
their own account. Either can play, pause or seek and both follow. When one gets
an ad the other waits, and both continue together afterwards. Tested on live
Peacock between two computers on one network, and on two simulated home networks;
not yet across two real ones. See [the project plan](docs/plan.md) and
[docs/live-testing.md](docs/live-testing.md) for tests on live Peacock.

## Watch together

Both people need the **same version** of Coplay and their own Peacock login.

1. Unzip `coplay-<version>.zip`. Open `chrome://extensions`, enable Developer
   mode, click **Load unpacked** and pick the folder containing `manifest.json`.
   Remove any older copy of Coplay (formerly Finger). Reload open Peacock tabs.
2. Both open the same episode. In Coplay, one chooses **Create party** and
   the other **Join party**.
3. The host clicks **Create invitation**, then **Copy code**, and sends it privately.
   The other pastes it, clicks **Join** and sends the answer back. The first
   pastes the answer and clicks **Connect**. Leave **Local test only** unchecked.
4. Use Peacock's own controls. Coplay shows a line over the video while it waits
   for something. Closing the pairing window doesn't end the party, but reloading
   or closing the Peacock tab does, and so does closing the laptop's lid.

Good to know:

- If the connection drops, both keep playing and Coplay reconnects by itself for
  up to ten minutes. Controls used meanwhile apply once it's back. Moving to
  another network, or a new address from the provider, needs new codes.
- With Peacock's tab in the background syncing goes on, but resuming may start a
  second or two late there before it catches up.
- Coplay never touches ads. If you seek past a break while paused, Peacock may
  wait at the ad, sometimes without showing it: press play.
- If a video has to load, the other waits for up to a minute. After a longer
  outage or when you both go to the next episode, syncing starts again by itself.
  Open Coplay to **Resync** or **Disconnect**.
- If Peacock shows "Something went wrong", press its **Dismiss** button. Syncing
  starts again by itself. If that leads to the episode list, open the episode
  again. Reloading the tab works too, but means pairing again.
- If something goes wrong, open **Party details & report** and press
  **Save report** on both sides before reloading Peacock. It holds times, positions and states, but
  no codes, addresses or video names.
- Codes expire after ten minutes. They contain connection credentials and
  possibly IP addresses, so only send them to the person you're watching with in
  a private chat. Coplay checks that the other side has the codes, not who it is.
- Pairing uses no signaling server. Direct only by default. Google STUN (`stun.l.google.com:19302`) sees your
  network address during pairing unless **Local test only** is on. Some
  routers and firewalls don't allow a direct connection; Coplay then says so.
  Trying a phone hotspot on one side usually tells whether that's the cause.
- The encrypted connection carries playback position, controls and the ID of the
  video, nothing else.

## Optional TURN backup

If direct pairing fails, start over with **Allow TURN as a backup** checked
on both sides. At least one person must paste a trusted provider's **client**
credentials as a single JSON object. The other can leave the field blank.

```json
{"urls":"turn:relay.example.org:3478","username":"example","credential":"example"}
```

`urls` can also be a list of `turn:` or `turns:` URLs. Never paste an API key
or a TURN shared secret. **Remember on this device** stores client credentials
unencrypted in this browser profile when creating or joining. **Forget saved
relay** removes them. Expiring credentials still need replacement.

Chrome gathers direct and relay candidates together, normally preferring direct.
The provider can see network addresses and allocate resources even if direct
wins. The pairing window and popup show the selected path. TURN carries only
encrypted WebRTC traffic, never Peacock video. Coplay includes no public TURN
credentials. Local test mode disables both TURN and STUN.

## Tests

`npm run test:sync` needs only Node 24: the sync engine with simulated time,
network and players, including random sessions (`SEEDS=5000 node --test
tests/fuzz.js`), and `tests/wiring.js`, two independent sessions over simulated WebRTC.

The browser tests need Chromium:

- `npm run sim` runs the built content script twice against two simulated Peacock
  players on one virtual clock. See [the correctness contract](docs/correctness.md).
  `SIM_SEED=42 SIM_COUNT=1 npm run sim` replays one generated history alongside
  fixed intent tests. Failures print a reduced history for the same property.
  Set `CHROMIUM=/usr/bin/chromium` if using system Chromium.

- `CYCLES=100 npm run soak` pairs, resyncs and disconnects the same two
  Chromium tabs repeatedly on synthetic media. Post-GC heap, document, node
  and listener counts go to `.local/test-results/soak/*/resources.jsonl`.
  This checks for growth, not every kind of leak. No Peacock login required.

- `tests/adapter.spec.js` runs the Peacock adapter against `tests/peacock-sim.js`,
  a scripted player that imitates behaviour recorded on live Peacock. `FUZZ=12000`
  widens its random sessions; `SEED=n SHOW=1` replays one and prints the trace.
  See [player measurements](docs/peacock.md). Put newly observed Peacock
  behaviour into the simulator first, then fix it.
- `tests/party.spec.js` and `pair.spec.js` run two packaged extensions with real
  WebRTC on a fake Peacock page with ads.

- `tests/hidden.spec.js` hides one side's tab, without Playwright's overrides.
  `HIDDEN=14` covers Chrome's stricter throttling after five minutes.
- `npm run test:network` puts each browser in its own home network behind a NAT
  router, with no root needed (Linux, `ip`, `nft`, `tc`, `coturn`): delay, loss, cut lines,
  Wi-Fi going away, blocked direct routes and TURN backup. `tests/network/lab.sh`
  can run any command in there.

The host orders commands from either person. Both players prepare at a shared
position and start at a deadline on the host's clock. Every two seconds the guest
compares positions: up to 0.5 s is closed by playing 8% faster or slower, more by
seeking. `src/sync/contracts.ts` defines the player, clock and transport.

## Record a player trace

For investigating Peacock's player itself, not needed for watching.

1. Open Coplay → **Diagnostics** → **Start recording**. Closing the popup is
   fine. Try Peacock’s own controls on content. Note whether the position sticks.
   Let any ad run untouched. Countdown and spinner are unverified DOM signals,
   not reliable ad classifications.
2. After playback resumes, **Stop recording** and **Export**. Save before
   reloading, closing the tab or starting another trace. For long sessions,
   capture a separate trace around an ad break.

The tab keeps the latest 2,400 entries in memory (250 ms samples plus media
changes and events, roughly 9 minutes). Export contains relative timing, video
state, element generation, boolean signals and up to six clock strings from
player controls or sliders per sample. These can include previews or hidden
times; they are not confirmed content positions. No surrounding text, URLs, account
information or media are included. Review the JSON before sharing. If the page lacks a
matching player, report that too.

## Develop on Linux

- `src/` — extension code, including HTML, CSS, icons and the manifest in `static/`.
- `tests/` — simulations, browser tests, network lab and live Peacock tools.
- `docs/` — plan, player observations and live testing guide.

`build/` is generated and safe to delete. Keep private traces and saved releases
in `.local/`, outside the build. Both directories are ignored by Git.

Use Node 24, npm and FFmpeg with libvpx. From the repository root:

```sh
npm ci
npx playwright install chromium
npm test
```

With system Chromium, skip the browser download and run
`CHROMIUM=/usr/bin/chromium npm test`. The suite builds `build/extension/`,
intercepts the Peacock URL
locally and tests generated video plus host-only WebRTC in two fresh profiles.
It opens the popup document in a separate tab targeting the fixture; it does
not log in or test DRM. Screenshots are in `.local/test-results/browser/`.

To build without testing, run `npm run build`. In Chrome’s **Load unpacked**
chooser, select `build/extension/`. To transfer it, zip the contents of that
folder with `manifest.json` at the top level.
