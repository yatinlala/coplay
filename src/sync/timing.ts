export const maxRoundTrip = 5000;

function median(values: number[]) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

export class Timing {
  offset = 0; // host minus guest
  rtt = 0;
  jitter = 0;
  private samples: number[] = [];

  sample(t0: number, t1: number, t2: number, t3: number) {
    const rtt = (t3 - t0) - (t2 - t1);
    if (rtt < 0 || rtt > maxRoundTrip) return false;
    const offset = ((t1 - t0) + (t2 - t3)) / 2;
    const best = Math.min(...this.samples);
    this.samples.push(rtt);
    if (this.samples.length > 12) this.samples.shift();
    // Replies delayed by an outage do not measure the connection. Averages would retain
    // them for many samples, and the engine would then tolerate a large drift.
    this.rtt = median(this.samples);
    this.jitter = median(this.samples.map(sample => Math.abs(sample - this.rtt)));
    // A much faster reply replaces all earlier estimates, because averaging would
    // retain their error.
    if (rtt < best - 30) this.offset = offset;
    else if (rtt <= best + 30) this.offset += (offset - this.offset) / 4;
    return true;
  }
}
