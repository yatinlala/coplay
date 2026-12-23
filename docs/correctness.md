# Coplay's correctness contract

This document is a specification. It does not claim that every property has been
proven. Times are in milliseconds. Positions and drift are in content seconds. A
party consists of one host and one guest with different roles. The host orders the
controls that it accepts. Concurrent controls have no global wall-clock order. A
seek does not imply an intent to play. A new party has no obligations to a previous
party.

## Safety: properties that hold even during faults

- S1. The extension never plays, pauses, seeks or adjusts the speed during an actual
  ad. Tests count calls at the player boundary, not only changes of position. A
  hidden pre-ad that ignores scrubber input is a known gap in the old fixture.
- The extension never leaves a player paused in an ad. A player that is ahead waits in content, before
  or after an ad. If the extension moves a player past an unplayed break, it starts playback before the
  seek, also if the party is paused, and pauses the player after the ad. There are three exceptions: the user pauses
  the ad, the user seeks past a break while the player is paused, and a party that is paused without
  an ad map, because the adapter then cannot detect a break in advance.
- S2–S5. Commands never cross parties or episodes. Only the host commits a revision.
  Stale revisions, runs and callbacks cannot supersede newer ones.
- S6–S9. There are no feedback loops or unbounded queues. A committed pause survives
  recovery unless a later play supersedes it. Teardown prevents further playback
  commands and releases the session's timers, listeners and connection.
- A page that reloads does not end the party. The state of a new player, after a reload or after an error
  page, never replaces the committed play or pause state or position. Only one page controls a party. A party whose tab was
  closed ends after four minutes.
- S10–S12. Direct-only mode excludes relay candidates. Reports contain no pairing
  credentials. The connection carries only protocol messages, never audio, video or
  page data.

## Progress: properties that hold after faults cease

- L1–L3. Assume the same episode, available players, permitted autoplay, a working
  ordered connection, finite ads and no new controls. Both sides then converge on the
  last accepted intent unless it is superseded. A paused ad requires the user to press
  play, and the extension never resumes it. A disconnected party has not converged.
- L4–L6. The party recovers after temporary outages within the reconnection period,
  after player replacement, after a page reload and after a resync. Tests check sustained content position
  and playback, not a single matching sample or two matching labels.
- L7–L9. Pairing, teardown and unrecoverable failures either complete or explain which
  action is required. A failure is not an acceptable result in a healthy scenario.

## Testing boundary

A scenario is data: the initial player options and an ordered list of external events
at absolute virtual times. A scenario never writes engine state. One scheduler orders
all deadlines and runs equal deadlines in insertion order. Network stalls delay
reliable messages but preserve their order. Packet loss and ICE belong in the network
lab.

Generate the scenario before executing it. Record the input history, the seed and the
source revision. When you reduce a failure, delete events without moving the remaining
ones, and accept a reduction only if it violates the same property. A missing
precondition is not a defect.

The browser simulation runs the built content script and the built connection script of each side
in separate realms. Its scope
starts with the local exchange of codes. Real compression completes before virtual time
starts. Random pairing secrets are opaque and are not part of the replay data. The
fixture holds the true player state. Browser scheduling, trusted gestures, real ICE, DRM
and ads on the live service still require independent acceptance tests.

The random sessions in `tests/fuzz.js` record a violation if a command of the engine leaves a player
paused in an ad. In one of four sessions the players have no ad map.

`tests/wiring.js` simulates page reloads. The timers and messages of a page end with it, as in Chrome,
and the notification of the offscreen document can arrive after the next page has loaded. Its random
sessions combine reloads, resyncs, controls and outages, but contain no ads. The browser simulator
does not reload pages yet.

## Current browser simulator coverage

`tests/sim/scenario.js` generates outages, variable propagation and seek delays, clock
offsets, and either competing controls or natural one-sided or unequal ads with optional
buffering and early countdown disappearance. Each history runs with and without
Peacock's ad map. `tests/sim.spec.js` also provides
hand-written histories for buffering, player replacement, and deliberate pause and seek
commands during a partition. Seeds 159, 396, 567 and 819 are stored as explicit
histories, so that changes to the generator do not affect them.

`tests/sim/world.js` checks the fixture's operation log, calls to replaced players, the
actual ad state, the mapping from raw to content time, and the number of timers that
remain after teardown. Every 250 ms it compares both reported positions with the true
positions and with each other. The positions must stay within 250 ms of each other for
five continuous seconds, with correct progression, within 60 seconds of the last
disturbance.

For generated runs without ads, `tests/sim/model.js` orders effective native controls by
their simulated arrival at the host. It predicts the final play or pause state and the
destination of a seek while paused, but not the exact elapsed playback after a play. The
model assumes the initially paused players and fixed propagation delay of these
scenarios, not arbitrary networks.

In-memory mutants must fail for the intended reason: accepting the older seek,
controlling an ad, extrapolating a stale snapshot into a break, or leaving a monitor
running. The Chromium soak test separately checks resource counts after garbage
collection across repeated sessions. Its limits cannot rule out slow leaks.
