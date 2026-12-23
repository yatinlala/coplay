// Positions are in content seconds, ad lengths in seconds of video. The ads are missing
// until Peacock has requested them. See docs/peacock.md.
export interface AdMap { id: number; duration: number; breaks: {at: number; ads?: number[]}[] }

// Peacock moves a seek that lands less than about 0.92 s before a played break to the end
// of the break. Measured in steps of 0.05 s.
const guard = 0.92;

// A seek from a later position to less than this many seconds after the start of an unplayed
// break also plays its ads. Observed live at 0.14 and 0.67 s, but not at 1.67 s.
const replay = 1;

const sum = (ads: number[]) => ads.reduce((total, ad) => total + ad, 0);

// Returns the possible lengths of a break if any of its listed ads can be omitted. The
// number of lengths can double with every ad, and `land` combines those of two breaks. A
// list with too many is searched only for the complete break, because the search blocks
// the page.
function lengths(ads: number[]) {
  let found = [0];
  for (const ad of ads) {
    found = [...new Set([...found, ...found.map(length => Math.round((length + ad) * 1000) / 1000)])];
    if (found.length > 128) return [sum(ads)];
  }
  return found.filter(length => length > 0);
}

// `listed` is the position in the map and `at` the position at which the break plays.
// `earlier` is set once the break has played. It contains the breaks that determined `at`.
interface Break { listed: number; at: number; ads: number[]; length?: number; confirmed: boolean; earlier?: Break[] }

// Converts between raw video time and content time. Peacock inserts a break into raw
// time when it plays. A played break remains there for as long as the video is loaded.
export class Timeline {
  private breaks: Break[];
  private landed?: number; // the raw time of the last seek that provably ended in content
  readonly id: number;

  constructor(map: AdMap) {
    this.id = map.id;
    this.breaks = map.breaks.map(({at, ads}) => ({listed: at, at, ads: ads ?? [], length: ads && sum(ads), confirmed: false}));
  }

  // Adopts ad lengths that became available later. The length of a played break is final.
  update(map: AdMap) {
    for (const b of this.breaks) {
      const ads = map.breaks.find(other => other.at === b.listed)?.ads;
      if (b.earlier || !ads) continue;
      b.ads = ads;
      b.length = sum(ads);
    }
  }

  // Peacock calculates the start of a break from the listed lengths of the earlier breaks,
  // so an omitted ad delays all later breaks by its length.
  private delay() {
    for (const b of this.breaks) {
      const earlier = b.earlier ?? this.breaks.filter(other => other.earlier && other.listed < b.listed);
      b.at = earlier.reduce((at, other) => at + sum(other.ads) - (other.length ?? 0), b.listed);
    }
  }

  private play(b: Break) {
    b.earlier ??= this.breaks.filter(other => other.earlier && other.listed < b.listed);
    this.delay();
  }

  // Raw time minus content time at a content position.
  offset(position: number) {
    return this.breaks.reduce((sum, b) => b.earlier && b.at <= position ? sum + (b.length ?? 0) : sum, 0);
  }

  // Seeks land up to 0.05 s before the start of a break.
  locate(raw: number): {position: number; ad: boolean} {
    let offset = 0;
    for (const b of this.breaks) {
      if (!b.earlier) continue;
      const start = b.at + offset;
      if (raw < start - 0.06) break;
      if (raw < start + (b.length ?? 0) - 0.01) return {position: b.at, ad: true};
      offset += b.length ?? 0;
    }
    return {position: Math.max(0, raw - offset), ad: false};
  }

  // Marks the break at `raw` as played. A countdown can appear before the break starts,
  // and hidden tabs are checked rarely, so a countdown permits a wider range. Without
  // one, only a paused video can be up to 0.06 s early. `sought` is set if the user started
  // a seek to an unknown position. Returns whether a break matched.
  enter(raw: number, countdown: boolean, paused = false, sought = false) {
    if (!countdown && raw === this.landed) return false;
    let offset = 0, best: Break | undefined, distance = Infinity;
    for (const b of this.breaks) {
      const past = raw - b.at - offset;
      const matches = countdown ? past > -1.5 && past < (b.length ?? 0) : past >= (paused ? -0.06 : 0) && past < (sought && !b.earlier ? replay : 0.1);
      if (matches && (b.earlier || b.length) && Math.abs(past) < distance) {
        best = b;
        distance = Math.abs(past);
      }
      if (b.earlier) offset += b.length ?? 0;
    }
    if (best) this.play(best);
    return !!best;
  }

  // Marks the break at `raw` as not played, unless a countdown confirmed it. The limit in
  // `replay` is approximate, so a seek can land near the start of a break that does not play.
  cancel(raw: number) {
    let offset = 0;
    for (const b of this.breaks) {
      if (!b.earlier) continue;
      const start = b.at + offset, end = start + (b.length ?? 0);
      offset += b.length ?? 0;
      if (raw < start - 0.06 || raw >= end) continue;
      if (b.confirmed) return false;
      b.earlier = undefined;
      this.delay();
      return true;
    }
    return false;
  }

  // Compares the current break with the countdown, which shows the seconds until the end
  // of the whole break. Peacock can omit a listed ad, so the length is corrected to the
  // ads that match. The countdown continues while an ad is stalled, so only the first
  // match counts. Returns false if no combination matches.
  confirm(raw: number, seconds: number) {
    let offset = 0;
    for (const b of this.breaks) {
      if (!b.earlier) continue;
      const start = b.at + offset, length = b.length ?? 0;
      offset += length;
      if (raw < start - 1.5 || raw >= start + length) continue;
      if (b.confirmed) return true;
      // The display can lag behind the video by about a second.
      const error = (candidate: number) => Math.abs(start + candidate - raw - seconds + 0.5);
      if (error(length) < 1.5) return b.confirmed = true;
      const best = lengths(b.ads).sort((x, y) => error(x) - error(y))[0];
      if (best === undefined || error(best) >= 1.5) return false;
      b.length = best;
      this.delay();
      return b.confirmed = true;
    }
    return false;
  }

  // Interprets the raw position after a scrubber seek to a whole second. The seek lands
  // exactly there or stops at an unplayed break. If neither matches, a listed ad was
  // omitted, so other lengths are tried, first for breaks without a confirmed length.
  // Landings are exact, whereas stops vary by a few hundredths of a second. A seek also
  // stops at a break whose ads are still missing. That break is not marked as played,
  // because its length would then be final.
  land(second: number, raw: number): 'content' | 'break' | undefined {
    const played = this.breaks.filter(b => b.earlier);
    const open = played.filter(b => !b.confirmed).slice(-2);
    const lands = () => {
      // A target just after the start of an unplayed break is its ad.
      if (this.breaks.some(b => !b.earlier && b.length !== 0 && second > b.at - 0.02 && second < b.at + replay)) return false;
      const snapped = this.breaks.find(b => b.earlier && second < b.at && second > b.at - guard)?.at ?? second;
      return Math.abs(snapped + this.offset(snapped) - raw) < 0.01;
    };
    const stop = () => this.breaks.find(b => {
      const past = raw - b.at - this.offset(b.at);
      return !b.earlier && b.length !== 0 && b.at < second + guard && past > -0.06 && past < replay + 0.05;
    });
    this.landed = raw;
    if (this.fit(open, lands)) return 'content';
    let stopped: Break | undefined;
    if (this.fit(open, () => !!(stopped = stop())) && stopped) {
      this.landed = undefined;
      if (stopped.length) this.play(stopped);
      return 'break';
    }
    // Without a countdown, a break may not have played at all.
    if (open.some(b => this.without(b, lands))) return 'content';
    if (this.fit(played.slice(-2), lands)) return 'content';
    this.landed = undefined;
  }

  // Marks a break as not played if the position then matches.
  private without(b: Break, matches: () => boolean) {
    const {earlier} = b;
    b.earlier = undefined;
    this.delay();
    if (matches()) return true;
    b.earlier = earlier;
    this.delay();
    return false;
  }

  // Tries combinations of possible lengths until one matches, and otherwise restores them.
  private fit([b, ...rest]: Break[], matches: () => boolean): boolean {
    if (!b) {
      this.delay();
      return matches();
    }
    const {length} = b;
    for (const candidate of [length, ...lengths(b.ads)]) {
      b.length = candidate;
      if (this.fit(rest, matches)) return true;
    }
    b.length = length;
    this.delay();
    return false;
  }

  // Returns whether raw time moved from just before a played break to just after it.
  skipped(from: number, to: number) {
    let offset = 0;
    return this.breaks.some(b => {
      if (!b.earlier) return false;
      const start = b.at + offset, end = start + (b.length ?? 0);
      offset += b.length ?? 0;
      return from > start - 1.5 && from < end && to > end - 0.1 && to < end + 1.6;
    });
  }

  // Returns whether a break that has not played lies after `from` and at or before `to`.
  unplayed(from: number, to: number) {
    return this.breaks.some(b => !b.earlier && b.at > from && b.at <= to);
  }

  // Returns the closest position at which the video can stop. A position immediately before
  // or after the start of an unplayed break cannot be distinguished from its ad.
  reachable(position: number) {
    for (const {at, earlier} of this.breaks) {
      const before = at - position;
      if (!earlier && before <= 0 && before > -0.12) return at + 0.12;
      if (before <= 0 || before >= (earlier ? guard + 0.03 : 0.1)) continue;
      if (!earlier) return Math.max(0, at - 0.1);
      return before < guard / 2 ? at + 0.03 : Math.max(0, at - guard - 0.03);
    }
    return position;
  }

  // Returns the whole second to select on the scrubber before a precise seek. It must be
  // on the same side of every break as the target, because the video loads only one
  // side. An unplayed break is crossed by the scrubber so that Peacock plays it.
  scrubber(position: number) {
    const aim = this.reachable(position), second = Math.floor(aim);
    const between = this.breaks.some(b => b.at <= aim && b.at > second + (b.earlier ? guard - 0.05 : 0));
    return between ? second + 1 : second;
  }
}
