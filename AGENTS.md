# Agent instructions for working on Coplay

Coplay is a Chrome extension that synchronizes Peacock playback between two users (currently) over a direct WebRTC connection. See the [README](README.md) for usage and commands, and the [correctness contract](docs/correctness.md) for the WIP plaintext specification.

## Rules that must hold

- Never play, pause, seek or change the speed of a player during an ad.
- Only the host commits revisions. The guest sends intents, and stale revisions, runs and callbacks have no effect.
- A committed pause survives recovery. Only a later play resumes playback.
- Validate every message and pairing code at the boundary before use.
- Never include pairing codes, credentials, network addresses or video names in reports, traces or logs.
- Direct connections are the default. Use a relay only when the user has enabled TURN.
- Closing a party releases its timers, listeners and connection, and prevents further playback commands.

## Structure

- `src/sync/` contains the engine. It has no DOM, Chrome or Peacock dependencies and uses only the interfaces in `src/sync/contracts.ts`.
- `src/adapters/peacock/` contains all Peacock selectors, time mapping and ad detection. `mapped.ts` controls players with an ad map, and `player.ts` measures positions if there is none.
- `src/transport/` contains pairing and the WebRTC connection.
- `src/extension/` connects these parts. `hub.ts` owns the connections, so that a party survives a page reload, and `session.ts` runs the engine in the content script. `link.ts` defines the messages between them. `connection.ts` runs the hub in a sandboxed frame of the offscreen document, `offscreen.ts` only forwards messages to it, and `worker.ts` only creates the offscreen document. `awake.ts` keeps the timers of a hidden tab running. `page.ts` runs in the page itself and only reads Peacock's ad map. `src/ui/` contains the popup and the pairing page, and `src/static/` contains their HTML and the manifest.
- `src/diagnostics/` records player traces and creates redacted reports.

## Code

- End a `switch` over a message kind with `satisfies never`, so that an unhandled kind fails the typecheck.
- Avoid non-null assertions (`!`) in new code. Handle null, or document the invariant that excludes it.
- Pass a `Clock` to new code that depends on time, so that tests can run it on virtual time.
- Use comments to record a reason, a constraint or observed browser and Peacock behavior that the code cannot express. Do not narrate the code. Keep existing comments that record such observations.
- When you work around a Chrome or Peacock defect, document the observed behavior and add a test that reproduces it.

## Testing

- Write the test first and confirm that it fails before you write the implementation. Test behavior and interfaces, not implementation details.
- Reproduce newly observed Peacock behavior in `tests/peacock-sim.js` before you fix it.
- `flake.nix` provides every tool that the commands below require. If direnv has not loaded it, prefix them with `nix develop -c`. Add new tools to the flake and do not rely on programs that are installed on the computer.
- Run `npm run check` while you work. It runs the typecheck, the linter and the sync tests.
- Run `npm test` before you finish a change to the adapter, transport, extension or UI. It also runs the browser tests, which require Chromium and FFmpeg.
- Run `npm run test:network` after you change connection or recovery code. It requires Linux.
- To run the random sync tests faster, divide the seeds between processes: `START=250 SEEDS=250 node --test tests/fuzz.js`.
- When a random test fails, report its seed and pin the failure as an explicit regression test.
- Avoid fixed sleeps. Use virtual time or poll for the condition with a deadline. To verify sustained playback, sample it throughout the interval.
- Use `npm run live` to test on real Peacock when the user asks for it. See [the live testing guide](docs/live-testing.md). It controls a signed-in browser in a Windows virtual machine that the user may also use for other work. Access only the Coplay test profile and never change account settings. It works only in the checkout in which it was set up. Do not run `setup` again in another checkout or worktree.
  - To start the virtual machine, run `npm run live -- up`. Do not open virt-manager. The command can take several minutes, so allow at least ten minutes before a timeout.
  - Only one agent can use the virtual machine at a time. If `up` reports that the connection is already open, ask the user before you continue, and do not run `down`.
  - When you finish testing, always run `npm run live -- down`. It shuts Windows down if `up` started it, and otherwise leaves it running because the user may be using it.
  - When the user asks you to stop the virtual machine, run `npm run live -- down --shutdown`. This also closes any other programs that are open in Windows.

## Docs

Update `README.md` and `docs/` in the same change as the behavior they describe. Reviews must check for outdated documentation and violations of the writing rules below. Describe a test as passed only if you ran it, and distinguish simulated results from results on live Peacock.

## Writing

These rules apply to documentation, code comments, test descriptions and commit messages. Apply them to the text you add or change.

- Use natural, idiomatic technical English. Avoid faux-plain or telegraphic phrasing.
- Do not replace standard technical terms (`determine`, `depend`, `become`, `return`, `specify`, `remove`, `request`) with vague everyday monosyllables (`says`, `lives`, `sits`, `goes`, `turns`, `answers`, `names`).
- Do not compress clauses into stubby nominalizations (`"its start"`, `"a job's end"`, `"the one before"`, `"the page asked for"`). Write "A party's lifetime depends on how it was closed", not "A party lives as long as its close says".
- Avoid anthropomorphic verbs in code comments and docs (`say`, `tell`, `hear`, `know`, `forget`, `give`, `sees`, `cares`, `wants`, `thinks`, `remember`).
- Keep comments and test descriptions brief, direct and literal.

## Commits

- Write commits in the style of mitchellh. Do not use jargon, semicolons or em dashes.
- Explain simply what was done and why. Make the message human friendly and easy to understand.
- Include benchmarks if they are relevant. Do not run any for the commit message. Include only results that were already part of the handoff.
- Include references if necessary.
- Do not add a co-author.
- Do not push.
