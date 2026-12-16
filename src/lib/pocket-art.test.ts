import { describe, expect, it } from 'vitest';
import { BAR_CUT_PX, BAR_WARP, JAWS, barSourceS, pocketArtVariantFor } from './pocket-art';

/** Dest `s` range the bar warp can touch for a jaw, with a little slack either side */
function sRange(j: (typeof JAWS)[number]): [number, number] {
  const cut = BAR_CUT_PX[j.kind];
  return [
    -cut - BAR_WARP.hold[j.kind] - BAR_WARP.easeIn[j.kind] - 6,
    j.slope * j.depth - cut + BAR_WARP.margin[j.kind] + BAR_WARP.easeOut[j.kind] + 6,
  ];
}

describe('pocket art variants', () => {
  it('only re-paints 7ft and snooker pockets', () => {
    expect(pocketArtVariantFor('7ft')).toBe('bar');
    expect(pocketArtVariantFor('12ft-snooker')).toBe('snooker');
    expect(pocketArtVariantFor('8ft')).toBeNull();
    expect(pocketArtVariantFor('9ft')).toBeNull();
  });
});

describe('bar box jaw warp', () => {
  const holes: Array<number | null> = [null, 40, 25, 8, 0];

  it('slides the cushion end, bevel and cast shadow back by exactly the cut', () => {
    for (const j of JAWS) {
      const cut = BAR_CUT_PX[j.kind];
      for (const t of [-j.shadow, -j.shadow / 2, 0, j.depth / 2, j.depth]) {
        const facing = j.slope * Math.min(Math.max(t, 0), j.depth);
        // The new nose / facing shows the stock one
        expect(barSourceS(j, facing - cut, t, null)).toBeCloseTo(facing, 6);
        expect(barSourceS(j, facing - cut - 10, t, null)).toBeCloseTo(facing - 10, 6);
      }
    }
  });

  it('leaves the artwork untouched far from the jaw', () => {
    for (const j of JAWS) {
      const [lo, hi] = sRange(j);
      expect(barSourceS(j, lo, 0, null)).toBeNull();
      expect(barSourceS(j, hi, 0, null)).toBeNull();
      // Well out onto the bed, below the cushion's cast shadow
      expect(barSourceS(j, 0, -j.shadow - BAR_WARP.bedFade - 1, null)).toBeNull();
    }
  });

  it('is continuous and never runs backwards, so it cannot open a seam or notch', () => {
    const problems: string[] = [];
    for (const j of JAWS) {
      const [lo, hi] = sRange(j);
      for (const holeS of holes) {
        for (let t = -j.shadow - BAR_WARP.bedFade - 2; t <= j.depth + 2; t += 0.5) {
          let prev: number | null = null;
          for (let s = lo; s <= hi; s += 0.25) {
            const from = barSourceS(j, s, t, holeS) ?? s;
            if (prev !== null) {
              // Monotonic (or clamped flat) along the rail...
              if (from < prev - 1e-9) problems.push(`backwards at ${j.nx},${j.ny} s=${s} t=${t}`);
              // ...and no jumps: a step of 0.25 px never skips more than a pixel of artwork
              if ((holeS === null || s < holeS - 1) && from - prev >= 1) {
                problems.push(`jump at ${j.nx},${j.ny} s=${s} t=${t} hole=${holeS}`);
              }
            }
            prev = from;
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('is continuous across rows (into the rail and out over the bed)', () => {
    for (const j of JAWS) {
      const [lo, hi] = sRange(j);
      for (let s = lo; s <= hi; s += 1) {
        let prev: number | null = null;
        for (let t = -j.shadow - BAR_WARP.bedFade - 2; t <= j.depth; t += 0.25) {
          const from = barSourceS(j, s, t, null) ?? s;
          if (prev !== null) expect(Math.abs(from - prev)).toBeLessThan(1);
          prev = from;
        }
      }
    }
  });

  it('never samples inside the pocket hole', () => {
    for (const j of JAWS) {
      const [lo, hi] = sRange(j);
      for (const holeS of holes) {
        if (holeS === null) continue;
        for (let t = -j.shadow; t <= j.depth; t += 1) {
          for (let s = lo; s <= hi; s += 0.5) {
            const from = barSourceS(j, s, t, holeS);
            if (from !== null) expect(from).toBeLessThanOrEqual(holeS - 1);
          }
        }
      }
    }
  });
});
