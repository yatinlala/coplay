# Testing on live Peacock

The automated tests use a simulated Peacock. Most surprises came from the real one,
so `tests/live/` drives real Chrome windows that are signed in to Peacock. These are
development tools for your own machines and account, not part of the extension.

**Remote debugging gives full control of that browser**, not just of Peacock. Keep the
port on loopback, reach other machines only through an SSH tunnel, and turn it off
afterwards. The scripts only touch Peacock's playback tabs and Coplay's own pages.

## Setup

1. Unpack a build and load it in each Chrome (`chrome://extensions`, Developer mode,
   **Load unpacked**). Open the same episode, then reload the tab.
2. Turn on remote debugging at `chrome://inspect/#remote-debugging`. Chrome then
   listens on `127.0.0.1:9222`, where HTTP `/json/version` gives 404; use the exact
   WebSocket path in the scripts. It asks **Allow remote debugging?** for every new
   connection, for about 90 s. The daemon therefore keeps one connection open.
3. For another machine, forward the port, e.g.
   `ssh -N -L 127.0.0.1:19224:127.0.0.1:9222 USER@HOST`. Its clock must be right, or
   Coplay refuses to pair.

In a copy of the repo after `npm ci`, with Node 24:

**Two windows in one browser** (left and right half, tunnelled to port 19223):

```sh
cd tests/live
node daemon.mjs &          # then Allow in Chrome
{ echo 'store.id = "EXTENSION_ID";'; cat reload.js; } | python3 cdp.py
python3 cdp.py < pair.js                      # pairs without the pairing page
```

**Two browsers**, one per side:

```sh
cd tests/live
node daemon.mjs 19223 19224 &
echo "return connect('A')" | python3 cdp.py   # Allow there, then the same for B
{ echo 'store.ids = ["ID_A", "ID_B"];'; cat two.js; } | python3 cdp.py
{ echo 'store.localOnly = false;'; cat pair.js; } | python3 cdp.py
```

On Peacock's page Chrome offers only `.local` names instead of local addresses. A
virtual machine behind NAT can't look them up. `store.addressB = 'ADDRESS_OF_B'`
before `pair.js` puts the real one into B's answer. Ordinary pairing is not tested then.

To try a new build, copy it over the unpacked folder and call
`chrome.runtime.reload()` in Coplay's page. That needs no clicks.

## Tests

```sh
python3 soak.py SEED 100                      # random controls, ads, outages
python3 long.py NAME 60                       # uninterrupted playback
```

- `soak.py` compares positions and, with both windows in one virtual machine
  (`vm.sh`), the pictures while paused. It saves both adapters' traces when something
  looks off. Don't run the browser tests meanwhile: a busy machine stutters.
- `long.py` observes the paired tabs without controlling playback. Use a new run
  name each time. Per-sample data and a final summary go to `.local/live/NAME.jsonl`.
  It checks raw playback and video frame progression independently; content drift
  is still based on Coplay positions because raw times include different ads.
  A disconnect, 90 seconds without healthy playback outside ads, a ten-minute
  ad or no measurable playback fails the run. Only `--recover` enables dismissing
  errors and reopening an episode via a previously configured `store.ep`.
- The adapter keeps its last 2000 decisions, times and positions only:
  `return (await store.ask(0, {action: 'trace'})).trace`.
- Peacock sometimes fails with "Something went wrong" by itself. **Dismiss** brings the
  video back and Coplay restarts.
- [Player observations](peacock.md) explain how to interpret raw and content positions.

## Results

2026-12-19, two browsers on the same local network, one account, one episode. The first
two lines ran on 0.5.1, the outage test on 0.5.2.

- An hour of playback: 54 min in sync, 6 min of ads, no error page. Gap median 0.04 s,
  99% within 0.16 s, at most 0.44 s.
- 150 random controls found a paused party that started playing after an outage,
  because Peacock's new player starts by itself. Fixed in 0.5.2.
- Network off on one side, 23 s without a link: in sync again 8 s after it returned. About
  60 shorter drops over 2.5 h recovered as well.
- A seek to just before the loaded part of a new player hung for good. Fixed in 0.5.3
  and recreated live twice: it frees itself in about 4 s.
- Closing the lid ends the pairing: Chrome closes the connection when the computer
  goes to sleep. 0.5.3 says so. There is no server to exchange new addresses, so only
  pairing again helps.

Not tested yet: two real home networks, and pairing by copying codes between them.
