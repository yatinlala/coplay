# Coplay's correctness contract

This is a specification, not a claim that every property has been proven.
Time is in ms; positions and drift are in content seconds. A party is one
host and one guest, not two interchangeable leaders. The host orders accepted
controls. Concurrent inputs have no global wall-clock order. A seek does not
by itself express a wish to play. A new party has no obligations to an old one.

## Safety: even during faults

- S1. No extension play, pause, seek or speed adjustment during an actual ad.
  Count calls at the player boundary, not just changes of position. A hidden
  pre-ad that ignores scrubber input is a known blind spot in the old fixture.
- S2–S5. No cross-party or cross-episode commands. Only the host commits a
  revision. Stale revisions, runs and callbacks cannot supersede newer ones.
- S6–S9. No feedback loops or unbounded queues. A committed pause survives
  recovery without a later play. Teardown prevents further playback commands
  and releases the session's timers, listeners and connection.
- S10–S12. Direct-only excludes relay candidates. No pairing credentials in
  reports. Only protocol messages, never audio, video or page data, cross the link.

## Progress: after faults cease

- L1–L3. With the same episode, available players, autoplay allowed, an
  ordered working link, finite ads and no new inputs, both sides settle on
  the last accepted intent unless superseded. A paused ad needs human play;
  never silently force it through. A disconnected party is not convergence.
- L4–L6. Recover after temporary outages within the reconnect window, player
  replacement and resync. Check sustained real content position and playback,
  not one matching sample or two matching UI labels.
- L7–L9. Pairing, teardown and unrecoverable failures must finish or explain
  what needs attention. Failure is not an acceptable result in healthy cases.

## Testing boundary

A scenario is data: initial player options and an ordered list of external
events at absolute virtual times. Never write engine state. One scheduler
orders deadlines, breaking ties by insertion. Network stalls delay reliable
messages in order; packet-level loss and ICE belong in the network lab.
Generate before executing. Keep the input history, seed and revision. Delete
events without moving the others when reducing failures. Only accept a
reduction reproducing the same property. A missing precondition is not a bug.

The browser simulation runs the built content script in two separate realms.
Its scope starts with local code exchange. Real compression completes before
virtual time starts; random pairing secrets are opaque, not replay data. The
fixture owns ground truth. Browser scheduling, trusted gestures, real ICE,
DRM and ads on the live service still require independent acceptance tests.

## What the browser simulator checks today

`tests/sim/scenario.js` generates outages, varying propagation and seek delays,
clock offsets, and either competing controls or natural one-sided/unequal ads
with optional buffering and early countdown disappearance.
`tests/sim.spec.js` also supplies hand-written histories for buffering,
replacement, and deliberate pause/seek commands during a partition. Seeds 159,
396, 567 and 819 are pinned as explicit histories, not calls into the changing generator.

`tests/sim/world.js` checks the fixture's operation log, old-player calls,
actual ad state, raw-to-content mapping, and remaining timer count after teardown.
Every 250 ms it compares both reported positions with fixture truth and each
other. Require five continuous seconds within 250 ms with correct progression
within 60 seconds of the last disturbance. For generated ad-free runs,
`tests/sim/model.js` orders effective native controls by their simulated arrival
at the host. It predicts final play/pause and the destination of a seek while
paused, not exact elapsed playback after a play. It assumes the initial paused
players and fixed propagation delay of these scenarios, not arbitrary networks.

In-memory mutations must fail for the intended reason: accepting the older
seek, touching an ad, extrapolating a stale snapshot onto a break, or leaving
a monitor alive. The Chromium soak separately checks post-GC resource counts
across repeated sessions. These budgets cannot rule out slow leaks.
