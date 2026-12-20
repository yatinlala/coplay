export function generator(seed) {
  let a = seed * 2654435761 >>> 0;
  return (n = 1) => { // mulberry32
    a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296 * n;
  };
}
