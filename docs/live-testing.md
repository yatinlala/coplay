# Testing on live Peacock

The automated tests use a simulated Peacock. Because most unexpected behavior was found
on the live service, `tests/live/` controls real Chrome windows that are signed in to
Peacock. These development tools are intended for your own computers and account. They are
not part of the extension.

**Remote debugging allows full control of the browser**, not only of Peacock. Keep the port
on the loopback interface, connect to other computers only through an SSH tunnel, and
disable remote debugging afterwards. The scripts access only Peacock playback tabs and
Coplay's own pages.

## Automated virtual machine

These commands run the live tests in a Windows virtual machine under libvirt. They require no
open virtual machine window and no approval for each connection. Prepare the machine once:

1. Run `npm run live -- setup --share DIR --domain NAME`, where `DIR` is a folder that is shared with
   Windows and `NAME` is the name of the virtual machine in libvirt.
2. In Windows, open Terminal as administrator, change to that folder and run
   the command that `setup` displayed.
3. Restart Windows. It signs in to the new `coplay` account and opens Chrome.
4. Sign in to Peacock in that window.

The script creates a standard Windows account without a password and enables automatic sign-in for
it. Other accounts keep their passwords and PINs. When this account signs in, a scheduled task
starts Chrome with a separate profile. The script also installs an SSH server that accepts only a
key from the host computer. `setup` determines the address of the host computer if the virtual
machine uses a libvirt network. Otherwise, specify it with `--host`. These restrictions apply to every account, so
SSH access that was configured earlier for other accounts stops working. The key permits a tunnel to
Chrome, but no commands or file access.
Standby is disabled. Run the script with `-Remove` to remove the account, the task, the access and
automatic sign-in.

```sh
npm run live -- up                  # start Windows if necessary and connect
npm run live -- probe 60 break      # record ad signals for 60 s in .local/live/
echo 'return peacock().length' | npm run --silent live -- run
npm run live -- down                # close the test browser and disconnect
```

The virtual machine needs only Chrome and the SSH server that the setup script installs. Node, the
build and the tests run on the host computer, and `flake.nix` provides their tools.

`up` can take several minutes while Windows starts. The new Chrome profile does not contain Coplay.
Load a build in it, as described below, before you test the extension.

`down` shuts Windows down only if `up` started it. Add `--keep` to leave it running or `--shutdown`
to shut it down in either case, which also closes other programs in Windows. If Windows keeps
running, Chrome opens again on Peacock's home page, so that the next `up` can connect.

Only one person or agent can use the virtual machine at a time. If a command that uses `run` is
interrupted, its script continues in the daemon until it finishes or `down` runs. Anyone who can run
these commands controls the test profile and its Peacock account.

## Manual setup

1. Unpack a build and load it in each Chrome (`chrome://extensions`, Developer mode,
   **Load unpacked**). Open the same episode in both windows, then reload the tabs.
2. Enable remote debugging at `chrome://inspect/#remote-debugging`. Chrome then listens on
   `127.0.0.1:9222`. A request to `/json/version` returns 404, so the scripts use the exact
   WebSocket path. For each new connection, Chrome displays **Allow remote debugging?** for
   about 90 s. The daemon therefore keeps one connection open.
3. To use another computer, forward its port, for example with
   `ssh -N -L 127.0.0.1:19224:127.0.0.1:9222 USER@HOST`. The clocks of both computers must be
   correct, because Coplay otherwise rejects the pairing codes.

Run the following commands in a copy of the repository after `npm ci`.

**Two windows in one browser** (left and right half of the screen, forwarded to port 19223):

```sh
cd tests/live
node daemon.mjs &          # then select Allow in Chrome
{ echo 'store.id = "EXTENSION_ID";'; cat reload.js; } | python3 cdp.py
python3 cdp.py < pair.js                      # pairs without the pairing page
```

**Two browsers**, one for each side:

```sh
cd tests/live
node daemon.mjs 19223 19224 &
echo "return connect('A')" | python3 cdp.py   # select Allow, then repeat for B
{ echo 'store.ids = ["ID_A", "ID_B"];'; cat two.js; } | python3 cdp.py
{ echo 'store.localOnly = false;'; cat pair.js; } | python3 cdp.py
```

On Peacock's page, Chrome exposes only `.local` names instead of local addresses. A virtual
machine behind NAT cannot resolve these names. Set `store.addressB = 'ADDRESS_OF_B'`
before you run `pair.js` to insert the real address into B's answer. This configuration does
not test ordinary pairing.

To test a new build, copy it over the unpacked folder and call `chrome.runtime.reload()` in
Coplay's page. This requires no clicks.

## Tests

```sh
python3 soak.py SEED 100                      # random controls, ads and outages
python3 long.py NAME 60                       # uninterrupted playback
```

- `soak.py` compares positions. If both windows are in one virtual machine (`vm.sh`), it also
  compares the pictures while paused. When it detects a discrepancy, it saves the traces of
  both adapters. Do not run the browser tests at the same time, because high load interrupts
  playback.
- `long.py` observes the paired tabs without controlling playback. Specify a new run name each
  time. It writes the samples and a final summary to `.local/live/NAME.jsonl`. It checks the
  progression of raw time and of video frames independently. Content drift still depends on
  the positions that Coplay reports, because raw times include different ads. The run fails
  after a disconnect, 90 seconds without healthy playback outside ads, a ten-minute ad, or if
  no playback is measurable. Only `--recover` permits the script to dismiss errors and reopen
  the episode configured in `store.ep`.
- The adapter keeps its last 2,000 decisions, which contain only times and positions. To read
  them, run `return (await store.ask(0, {action: 'trace'})).trace`.
- Peacock sometimes displays "Something went wrong" without an apparent cause. **Dismiss**
  restores the video, and Coplay restarts synchronization.
- [The player observations](peacock.md) explain how to interpret raw and content positions.

## Results

The tests on 2026-12-19 used two browsers on the same local network, with one account and one
episode. The first two tests used version 0.5.1, and the outage test used 0.5.2.

- One hour of playback consisted of 54 minutes in sync and 6 minutes of ads, without an error
  page. The median difference was 0.04 s, 99% of the samples were within 0.16 s, and the
  maximum was 0.44 s.
- 150 random controls revealed that a paused party started playing after an outage, because
  Peacock's new player starts automatically. Version 0.5.2 fixes this defect.
- Disabling the network on one side interrupted the connection for 23 s. The party was in sync 8 s
  after the connection returned. It also recovered from about 60 shorter interruptions over
  2.5 hours.
- A seek to a position immediately before the buffered range of a new player hung permanently.
  Version 0.5.3 fixes this defect. The condition was reproduced live twice, and the player
  recovered in about 4 s.
- Closing the lid ends the pairing, because Chrome closes the connection when the computer enters
  sleep. Version 0.5.3 displays this reason. Without a server to exchange new addresses, the only
  solution is to pair again.

The reload test on 2026-12-23 used two windows of one Chrome 159 in the virtual machine, with one
account and one episode.

- All 22 reloads outside ads restored the party without new codes: reloads of the host, of the guest
  and of both pages, while playing and while paused. Paused parties remained paused. The five
  reloads whose steps were recorded returned to sync in 4 to 7 s.
- After one tab was closed for 8 s, a new tab with the same episode continued the party 6 s after it
  opened.
- After the host reloaded during an ad break, both players continued at the position of the
  preceding seek. This took two minutes, because the host started its ads only after those of the guest.
- After this was fixed, the test was repeated four times. The ads of both players overlapped, and the
  party was in sync 93 to 97 s after the seek, with breaks of about 90 s. In two of the four runs,
  Peacock itself opened the page in the ad, so only the other two test the fix: one reload of the host
  and one of the guest.
- When a user sought past a break while the party was paused, the other player played its ad. The ad
  of the user who sought waited for play.
- 80 random controls with `soak.py` had a median difference of 7 ms. None of the flagged samples was
  caused by a wrong position of Coplay, but Peacock displayed an error page twice. After the second one, the party
  continued 112 s too late, because Peacock's new player started there. A new player now returns to the
  position of the party. The simulation reproduces the defect. Live, both sides returned to the correct
  position after the network of one side was disabled until Peacock replaced its player, but Peacock's
  new player also started close to that position.
- 120 more random controls had a median difference of 5 ms. The flagged samples were three error pages
  of Peacock, one timeout while such a page was displayed, and two pictures that differed because of
  Peacock's controls or a scene cut between two frames.

These tests did not measure a tab that is hidden for a long time or a reload in two separate browsers.

Two real home networks, and pairing by copying codes between them, have not been tested yet.
