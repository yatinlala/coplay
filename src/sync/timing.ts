export class Timing {
  offset = 0; // host minus guest
  rtt = 0;
  jitter = 0;
  private samples: number[] = [];

  sample(t0: number, t1: number, t2: number, t3: number) {
    const rtt = (t3 - t0) - (t2 - t1);
    if (rtt < 0 || rtt > 5000) return false;
    const offset = ((t1 - t0) + (t2 - t3)) / 2;
    this.samples.push(rtt);
    if (this.samples.length > 12) this.samples.shift();
    if (this.samples.length === 1) {
      this.offset = offset;
      this.rtt = rtt;
    } else {
      this.jitter += (Math.abs(rtt - this.rtt) - this.jitter) / 4;
      this.rtt += (rtt - this.rtt) / 4;
      if (rtt <= Math.min(...this.samples) + 30) this.offset += (offset - this.offset) / 4;
    }
    return true;
  }
}
