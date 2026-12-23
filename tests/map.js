import test from 'node:test';
import assert from 'node:assert/strict';
import { Timeline } from '../src/adapters/peacock/map.ts';

// Positions, lengths and raw times recorded on Peacock on 2026-12-22.
const map = {id: 1, duration: 1297.379, breaks: [{at: 424.507, ads: [60.06]}, {at: 991.199, ads: [90.09]}, {at: 1234.108, ads: [60.06]}]};
const near = (actual, expected, within = 0.01) => assert.ok(Math.abs(actual - expected) < within, `${actual}, expected ${expected}`);

test('raw time includes only the breaks that have played, in any order', () => {
  const timeline = new Timeline(map);
  near(timeline.locate(979.344).position, 979.344);
  assert.ok(timeline.enter(990.406, true));
  assert.deepEqual(timeline.locate(1011.482), {position: 991.199, ad: true});
  near(timeline.locate(1081.374).position, 991.284);
  near(timeline.locate(1090.66).position, 1000.57);
  near(timeline.locate(600.542).position, 600.542);
  assert.ok(timeline.enter(424.895, true));
  near(timeline.locate(490.392).position, 430.332);
  near(timeline.locate(1150.816).position, 1000.666);
  near(timeline.locate(300.621).position, 300.621);
  assert.ok(timeline.enter(1384.3, true));
  assert.deepEqual(timeline.locate(1387.905), {position: 1234.108, ad: true});
});

test('a break before the content shifts every position', () => {
  const timeline = new Timeline({...map, breaks: [{at: 0, ads: [15.015]}, ...map.breaks]});
  assert.ok(timeline.enter(0, true));
  assert.ok(timeline.locate(15).ad);
  near(timeline.locate(100.015).position, 85);
  assert.ok(timeline.enter(438.88, true));
  near(timeline.locate(504.385).position, 429.31);
  // A paused seek stopped 0.04 s before the calculated start, without a countdown.
  assert.ok(timeline.enter(1066.232, false, true));
  assert.ok(timeline.locate(1066.232).ad);
});

test('a position near an unplayed break is not mistaken for its ad', () => {
  const timeline = new Timeline(map);
  assert.ok(!timeline.enter(424.4, false, true));
  assert.ok(!timeline.enter(424.49, false));
  assert.ok(!timeline.enter(420, true));
  assert.ok(!timeline.locate(424.6).ad);
  // A seek can also bypass the break and land shortly after it.
  assert.ok(!timeline.enter(425, false));
  // Playback is checked every 50 ms.
  assert.ok(timeline.enter(424.56, false));
  assert.ok(!timeline.locate(424.4).ad && timeline.locate(424.46).ad);
});

test('an ad with an unknown length is detected, but not marked as played until its length is available', () => {
  const timeline = new Timeline({...map, breaks: map.breaks.map(({at}) => ({at}))});
  assert.ok(!timeline.enter(424.6, true));
  assert.ok(!timeline.enter(424, true));
  assert.ok(!timeline.enter(424.55, false));
  assert.equal(timeline.land(430, 424.507), 'break');
  near(timeline.offset(500), 0); // The break is not marked as played.
  timeline.update(map);
  assert.ok(timeline.enter(424.6, true));
  assert.ok(timeline.unplayed(991, 991.2), 'the update does not move the later breaks');
  timeline.update({...map, breaks: [{at: 424.507, ads: [15]}]});
  near(timeline.offset(500), 60.06);
});

test('an ad that Peacock omits is detected by the countdown', () => {
  // The list contained 75.075 s of ads, of which Peacock played 60.06 s.
  const at = 499.332, timeline = new Timeline({id: 1, duration: 1288.621, breaks: [{at, ads: [30.03, 15.015, 30.03]}, {at: 738.863, ads: [60.06, 15.015, 15.015]}]});
  assert.ok(timeline.enter(498.512, true));
  assert.ok(timeline.confirm(498.512, 61));
  assert.ok(!timeline.locate(559.4).ad);
  near(timeline.offset(500), 60.06);
  // The countdown continues during a stall, so a later reading does not change the length.
  assert.ok(timeline.confirm(510, 20));
  near(timeline.offset(500), 60.06);
  // The next break was complete. The countdown showed 91 before the break started.
  const complete = new Timeline({id: 1, duration: 1288.621, breaks: [{at, ads: [90.09]}, {at: 738.863, ads: [60.06, 15.015, 15.015]}]});
  complete.enter(500, true);
  complete.enter(828.076, true);
  for (const [raw, seconds] of [[828.076, 91], [841.396, 78], [859.411, 60]]) assert.ok(complete.confirm(raw, seconds));
  near(complete.offset(800), 180.18);
  // The countdown continues during a stall, so later readings do not change the length.
  assert.ok(complete.confirm(841.396, 48));
  near(complete.offset(800), 180.18);
  const wrong = new Timeline({id: 1, duration: 600, breaks: [{at: 100, ads: [47]}]});
  wrong.enter(100, true);
  assert.ok(!wrong.confirm(100, 30), 'no combination of ads matches');
  assert.ok(!wrong.confirm(100, 44), 'no combination of ads matches');
});

test('an omitted ad delays the later breaks', () => {
  // The first break listed 120.12 s of ads, of which 90.09 s played. The second one then
  // started 30.03 s after its listed position.
  const timeline = new Timeline({id: 1, duration: 1288.621, breaks: [{at: 499.332, ads: [30.03, 30.03, 30.03, 30.03]}, {at: 738.863, ads: [60.06, 15.015]}, {at: 1243.117, ads: [75.075, 15.015]}]});
  assert.ok(timeline.enter(499.4, true));
  assert.ok(timeline.confirm(499.4, 91));
  assert.ok(!timeline.enter(829.05, false));
  assert.ok(!timeline.locate(840).ad);
  assert.ok(!timeline.unplayed(700, 768) && timeline.unplayed(700, 769));
  assert.ok(timeline.enter(858.2, true));
  assert.ok(timeline.confirm(899.867, 35));
  assert.ok(timeline.locate(934).ad && !timeline.locate(934.1).ad);
  for (const [position, offset] of [[800, 165.165], [760, 90.09], [520, 90.09], [450, 0]]) near(timeline.offset(position), offset);
});

test('an exact seek to just before an unplayed break is not mistaken for its ad', () => {
  const timeline = new Timeline({id: 1, duration: 600, breaks: [{at: 195.045, ads: [30.03]}]});
  assert.equal(timeline.land(195, 195), 'content');
  assert.ok(!timeline.enter(195, false, true));
  assert.ok(timeline.enter(195.04, false, true));
  // A seek to exactly the start of a break stops at the ad.
  const exact = new Timeline({id: 1, duration: 600, breaks: [{at: 150, ads: [30.03]}]});
  assert.equal(exact.land(150, 150.01 - 0.001), 'break');
  // A countdown is conclusive even at the position of an exact seek.
  const late = new Timeline({id: 1, duration: 600, breaks: [{at: 195.045, ads: [30.03]}]});
  assert.equal(late.land(195, 195), 'content');
  assert.ok(late.enter(195, true));
});

test('a seek that stops near the start of an unplayed break is its ad', () => {
  const create = at => new Timeline({id: 1, duration: 600, breaks: [{at, ads: [30.03]}]});
  assert.equal(create(194.95).land(195, 194.96), 'break');
  assert.equal(create(194.95).land(200, 194.91), 'break');
  // Observed live: a seek from a later position to 0.33 s before or 0.67 s after the start.
  assert.equal(create(499.332).land(499, 499.832), 'break');
  assert.equal(create(499.332).land(500, 500.011), 'break');
  assert.equal(create(499.332).land(510, 510), 'content');
  assert.ok(create(194.95).enter(195.03, false, true));
  assert.ok(!create(194.95).enter(195.5, false, true));
  assert.ok(create(194.95).enter(195.5, false, true, true));
});

test('a seek to just before a played break lands at its end', () => {
  const timeline = new Timeline({id: 1, duration: 600, breaks: [{at: 100.5, ads: [30.03]}]});
  timeline.enter(100.5, true);
  assert.equal(timeline.land(100, 130.53), 'content');
  assert.equal(timeline.land(99, 99), 'content');
});

test('a break stays where it played when an earlier break plays later', () => {
  const timeline = new Timeline({id: 1, duration: 600, breaks: [{at: 100, ads: [30.03, 15.015]}, {at: 300, ads: [30.03]}, {at: 500, ads: [15.015]}]});
  assert.ok(timeline.enter(300, true));
  assert.ok(timeline.enter(100, true));
  assert.ok(timeline.confirm(100, 30));
  assert.ok(timeline.enter(330.05, true), 'the break plays again');
  assert.ok(timeline.locate(330.05).ad && timeline.locate(360).ad && !timeline.locate(360.1).ad);
  assert.ok(timeline.unplayed(515, 515.1), 'the omitted ad delays the break that has not played');
});

test('only a jump from just before a played break to its end is automatic', () => {
  const timeline = new Timeline(map);
  timeline.enter(424.507, true);
  const start = 424.507, end = start + 60.06;
  for (const [from, to] of [[start - 0.02, end + 1], [start - 1, end], [start + 0.05, end + 1]]) assert.ok(timeline.skipped(from, to), `${from} to ${to}`);
  for (const [from, to] of [[start - 10, end + 0.5], [start - 1, end + 9], [end + 10, end + 1], [start - 1, end - 3], [990, 1052]]) assert.ok(!timeline.skipped(from, to), `${from} to ${to}`);
});

test('a scrubber seek corrects an omitted ad that had no countdown', () => {
  const breaks = [{at: 100, ads: [30.03, 15.015]}, {at: 300.4, ads: [15.015, 60.06]}, {at: 500, ads: [15.015]}];
  const create = () => { const timeline = new Timeline({id: 1, duration: 600, breaks}); timeline.enter(100, false); return timeline; };
  let timeline = create();
  assert.equal(timeline.land(143, 188.045), 'content');
  near(timeline.offset(143), 45.045);
  timeline = create();
  assert.equal(timeline.land(143, 173.03), 'content');
  near(timeline.offset(143), 30.03);
  timeline = create();
  // The start of the next break does not depend on the omitted ad. A later seek reveals
  // the ad, which also moves the break that has played in the meantime.
  assert.equal(timeline.land(400, 345.45), 'break');
  assert.ok(timeline.locate(346).ad);
  assert.equal(timeline.land(143, 173.03), 'content');
  near(timeline.offset(143), 30.03);
  near(timeline.offset(315.3), 30.03);
  near(timeline.offset(315.5), 105.105);
  // A seek that lands a few seconds early matches nothing and changes nothing.
  timeline = create();
  assert.equal(timeline.land(200, 240.4), undefined);
  near(timeline.offset(143), 45.045);
  timeline.land(143, 173.03);
  assert.equal(timeline.land(200, 240.4), undefined);
  near(timeline.offset(143), 30.03);
  assert.ok(timeline.unplayed(315.4, 315.42));
});

test('a scrubber seek corrects a break without a confirmed length first', () => {
  const timeline = new Timeline({id: 1, duration: 600, breaks: [{at: 100, ads: [30.03, 15.015]}, {at: 300, ads: [15.015, 60.06]}]});
  timeline.enter(100, false);
  timeline.enter(345.045, true);
  assert.ok(timeline.confirm(345.045, 76));
  assert.equal(timeline.land(400, 505.105), 'content');
  near(timeline.offset(200), 30.03);
  // A stalled countdown can confirm a wrong length, which a later seek also corrects.
  assert.equal(timeline.land(400, 490.09), 'content');
  near(timeline.offset(400), 90.09);
});

test('a break that was assumed without a countdown and did not play is corrected by the next seek', () => {
  const timeline = new Timeline({id: 1, duration: 600, breaks: [{at: 80, ads: [15.015, 30.03]}]});
  assert.ok(timeline.enter(80, false));
  assert.equal(timeline.land(336, 336), 'content');
  near(timeline.offset(336), 0);
  assert.ok(timeline.enter(80, false));
  assert.ok(timeline.cancel(82));
  assert.ok(!timeline.locate(82).ad);
  // A countdown proves that the break played.
  assert.ok(timeline.enter(80, true) && timeline.confirm(80, 45));
  assert.ok(!timeline.cancel(82));
});

// Every combination of played breaks, with positions around each of them.
for (const at of [424.507, 991.199, 1234.108, 150, 150.98, 150.7, 150.1]) {
  test(`positions around a break at ${at} are reachable and convert exactly`, () => {
    const breaks = [{at: 60, ads: [30.03]}, {at, ads: [90.09]}, {at: at + 100.3, ads: [15.015]}];
    for (let played = 0; played < 8; played++) {
      const timeline = new Timeline({id: 1, duration: 2000, breaks});
      breaks.forEach((b, i) => { if (played >> i & 1) assert.ok(timeline.enter(b.at + timeline.offset(b.at - 0.001), true)); });
      const positions = Array.from({length: 600}, (_, i) => at - 3 + i / 100);
      for (const position of [...positions, at]) {
        const aim = timeline.reachable(position), second = timeline.scrubber(position), current = !!(played & 2);
        const context = `position ${position}, played ${played}, aim ${aim}, scrubber ${second}`;
        assert.ok(Math.abs(aim - position) <= 0.5, context);
        assert.ok(Math.abs(second - aim) <= 1, context);
        const {position: found, ad} = timeline.locate(aim + timeline.offset(aim));
        assert.ok(!ad && Math.abs(found - aim) < 0.001, context);
        assert.ok(aim >= at || aim < at - (current ? 0.92 : 0.06), context);
        // The scrubber and the target are on the same side of the break. Peacock moves
        // a position up to 0.92 s before a played break to its end.
        const after = second >= at - (current ? 0.92 : 0);
        assert.equal(after, aim >= at, context);
        assert.ok(!timeline.unplayed(second, aim), context);
      }
    }
  });
}

test('a seek stops at a break whose ads are still missing', () => {
  const timeline = new Timeline({...map, breaks: map.breaks.map(({at}) => ({at}))});
  assert.equal(timeline.land(600, 424.517), 'break');
  assert.equal(timeline.land(600, 600), 'content');
  timeline.update(map);
  assert.equal(timeline.land(600, 424.517), 'break');
  assert.ok(timeline.locate(424.6).ad);
});

test('many ads of different lengths do not block the page', () => {
  const ads = [31.231, 57.914, 12.377, 44.843, 71.519, 23.681, 8.293, 65.177, 38.459, 19.841, 50.063];
  const timeline = new Timeline({id: 1, duration: 600, breaks: [100, 200, 300].map(at => ({at, ads}))});
  const length = ads.reduce((a, b) => a + b);
  assert.ok(timeline.enter(100, false));
  assert.ok(timeline.enter(200 + length, false));
  const start = performance.now();
  assert.equal(timeline.land(250, 5000), undefined);
  assert.ok(performance.now() - start < 1000);
  assert.equal(timeline.land(250, 250 + 2 * length), 'content');
});
