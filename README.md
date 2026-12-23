# Coplay

Coplay is a two-person watch party extension for Peacock that connects both
browsers directly by default. Each person streams from their own account. Either
person can play, pause or seek, and both players follow. When one player shows an
ad, the other waits, and both continue together afterwards.

Coplay has been tested on live Peacock between two computers on one network and on
two simulated home networks, but not yet between two real home networks. See
[the project plan](docs/plan.md) and [the live testing guide](docs/live-testing.md).

## Watch together

Both people need the **same version** of Coplay and their own Peacock login.

1. Unzip `coplay-<version>.zip`. Open `chrome://extensions`, enable Developer
   mode, click **Load unpacked** and select the folder that contains
   `manifest.json`. Remove any older copy of Coplay (formerly Finger). Reload open
   Peacock tabs.
2. Both people open the same episode. In Coplay, one person selects **Create
   party** and the other selects **Join party**.
3. The host clicks **Create invitation**, then **Copy code**, and sends the code
   privately. The guest pastes it, clicks **Join** and sends the answer back. The
   host pastes the answer and clicks **Connect**. Leave **Local test only**
   unchecked.
4. Use Peacock's own controls. While Coplay waits, it displays the reason over the
   video. Closing the pairing window does not end the party. If you reload the
   Peacock tab, the other player waits and both continue where they were. If you close
   the tab, open the episode in a new tab within four minutes to continue. Closing Chrome,
   reloading the extension or closing the laptop's lid ends the party.

### Connection

- If the connection drops, both players keep playing and Coplay attempts to
  reconnect for up to ten minutes. Controls used during the outage apply after the
  connection returns. If you switch networks or your provider assigns a new
  address, pair again with new codes.
- Pairing requires no signaling server. Connections are direct by default. Google
  STUN (`stun.l.google.com:19302`) receives your network address during pairing
  unless **Local test only** is checked.
- Some routers and firewalls prevent a direct connection. Coplay then displays an
  error. To check whether a network is the cause, connect one computer through a
  phone hotspot.
- The encrypted connection carries playback positions, controls, timing and status
  messages, and the ID of the video. It never carries audio or video.

### Playback

- Coplay never controls ads. If you seek past a break while paused, Peacock may
  wait at the ad, sometimes without displaying it. Press play to continue. The other
  player usually plays its ad immediately and then waits.
- If Peacock keeps loading after a jump to near the end of an episode, select a
  position again.
- If one video has to load, the other waits for up to a minute. Synchronization
  restarts automatically after a longer outage, or when both people open the next
  episode. To restart or end it manually, open Coplay and select **Resync** or
  **Disconnect**.
- Synchronization continues while the Peacock tab is in the background, but
  playback there may resume a second or two late before it catches up.
- If Peacock displays "Something went wrong", press **Dismiss**. Synchronization
  restarts automatically. If Peacock returns to the episode list, open the episode
  again. Reloading the tab also resolves the error, and the party continues.

### Privacy and reports

- Codes expire after ten minutes. They contain connection credentials and may
  contain IP addresses, so send them only in a private chat to the person you are
  watching with. Coplay verifies that the other side has the codes, but cannot
  verify that person's identity.
- To report a problem, open **Party details & report** and select **Save report**
  on both sides before reloading Peacock. The report contains times, positions and
  states, but no codes, addresses or video titles.

## Optional TURN backup

If direct pairing fails, start over with **Allow TURN as a backup** checked on both
sides. At least one person must paste **client** credentials from a trusted
provider as a single JSON object. The other person can leave the field blank.

```json
{"urls":"turn:relay.example.org:3478","username":"example","credential":"example"}
```

`urls` can also be a list of `turn:` or `turns:` URLs. Never paste an API key or a
TURN shared secret. If **Remember on this device** is checked, creating or joining
a party stores the client credentials unencrypted in this browser profile.
**Forget saved relay** removes them. Expired credentials must be replaced.

Chrome gathers direct and relay candidates at the same time and normally prefers a
direct path. The provider can observe network addresses and allocate resources even
if a direct path is selected. The pairing window and the popup display the selected
path. TURN carries only encrypted WebRTC traffic, never Peacock video. Coplay
includes no public TURN credentials. **Local test only** disables both TURN and STUN.

## Tests

`npm run check` runs the typecheck, the linter and the sync tests. `npm test` also
runs the browser tests. GitHub Actions runs both sets on every push.

`npm run test:sync` requires only Node. It tests the sync engine with simulated
time, networks and players, including random sessions with outages (`SEEDS=5000 node --test
tests/fuzz.js`), and the conversion between raw and content time (`tests/map.js`).
`tests/wiring.js` runs two independent sessions over simulated
WebRTC.

The browser tests use the Chromium from `flake.nix`:

- `npm run sim` runs the built content script twice against two simulated Peacock
  players on one virtual clock. See [the correctness contract](docs/correctness.md).
  `SIM_SEED=42 SIM_COUNT=1 npm run sim` replays one generated history in addition
  to the fixed intent tests. A failure prints a reduced history that violates the
  same property.
- `CYCLES=100 npm run soak` repeatedly pairs, resyncs and disconnects the same two
  Chromium tabs with synthetic media. It writes the heap, document, node and
  listener counts after garbage collection to
  `.local/test-results/soak/*/resources.jsonl`. This test detects growth, but not
  every kind of leak. It requires no Peacock login.
- `tests/adapter.spec.js` runs the Peacock adapter against `tests/peacock-sim.js`, a
  scripted player that reproduces behavior recorded on live Peacock. It runs once with
  Peacock's ad map (`--project=mapped`) and once without it (`--project=default`).
  `FUZZ=12000` runs the random sessions with seeds below 12,000, and `FROM=4000` skips the
  first 4,000. `SEED=n SHOW=1` replays one session and prints its trace. `WILD=1`
  adds longer sessions with several breaks, stalls and hidden tabs, of which about 1 in 55
  still fails.
  See [the player
  observations](docs/peacock.md). Reproduce newly observed Peacock behavior in the
  simulator before you fix it.
- `tests/party.spec.js` and `tests/pair.spec.js` run two packaged extensions with
  real WebRTC on a simulated Peacock page with ads.
- `tests/hidden.spec.js` hides the tab on one side without Playwright's visibility
  overrides. It shortens the time after which Chrome runs the timers of a hidden page only once
  per minute. `HIDDEN=14` tests for 14 minutes.
- `npm run test:network` places each browser in its own home network behind a NAT
  router. It covers delay, packet loss, interrupted links, Wi-Fi loss, blocked direct
  paths and the TURN backup. It requires Linux, but not root.
  `tests/network/lab.sh` can run any command in this environment.

## How synchronization works

The host orders commands from both people. Both players prepare at a shared position
and start at a deadline on the host's clock. Every two seconds the guest compares
positions. It corrects a difference of up to 0.5 s by playing 8% faster or slower,
and a larger difference by seeking. `src/sync/contracts.ts` defines the player,
clock and transport interfaces.

The connection belongs to an offscreen document of the extension, not to the Peacock tab, so it
survives when the page reloads. `src/extension/hub.ts` holds the last committed state of the party,
which the new page restores. The hub runs in a sandboxed frame, because Chrome would otherwise put
local network addresses into the pairing codes and bind the connection to one network interface. The
tab keeps a data channel to itself during a party, which exempts it from the slow timers that Chrome
applies to hidden pages. A
service worker creates the offscreen document. The extension requires the `offscreen` permission and
Chrome 116 or later.

## Record a player trace

Traces help to investigate Peacock's player. They are not required for watching.

1. Open Coplay, expand **Diagnostics** and select **Start recording**. You can close
   the popup. Use Peacock's own controls during content and check whether the
   position is retained. Let any ad play without interaction. The countdown and
   spinner signals are unverified DOM signals and do not reliably identify ads.
2. After playback resumes, select **Stop recording**, then **Export**. Save the trace
   before you reload the tab, close it or start another trace. During long sessions,
   record a separate trace around an ad break.

The tab keeps the latest 2,400 entries in memory: samples every 250 ms, media changes
and media events, which cover about 9 minutes. Each entry contains relative timing,
the video state, the element generation, boolean signals and up to six clock strings
from player controls or sliders. The clock strings can include previews or hidden
times and are not confirmed content positions. The trace contains no surrounding text,
URLs, account information or media. Review the JSON before you share it. If the page
has no matching player, report that as well.

## Develop on Linux

- `src/` contains the extension code. `src/static/` contains the HTML, CSS, icons and
  manifest.
- `tests/` contains the simulations, browser tests, network lab and live Peacock tools.
- `docs/` contains the plan, correctness contract, player observations and live testing
  guide.

`build/` is generated and safe to delete. Keep private traces and saved releases in
`.local/`, outside the build. Git ignores both directories.

`flake.nix` provides every tool that is required to build and test Coplay on Linux. With direnv,
run `direnv allow` once, and the tools are then available whenever you enter the directory. Without
direnv, run `nix develop`. Then run:

```sh
npm ci
npm test
```

The browser tests build `build/extension/`, intercept the Peacock URL locally, and use
generated video and host-only WebRTC in two new profiles. They open the popup document in a
separate tab that targets the simulated page. They do not log in to Peacock or test DRM.
Screenshots are written to `.local/test-results/browser/`.

To build without testing, run `npm run build`. In Chrome's **Load unpacked** dialog,
select `build/extension/`. To transfer the build, create a zip file of that folder's
contents with `manifest.json` at the top level.
