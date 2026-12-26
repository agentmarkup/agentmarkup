import { describe, expect, it } from 'vitest';

import { LINEAR_SIZES, expectLinear, expectLinearAsync } from './linear.js';

const LARGEST = LINEAR_SIZES[LINEAR_SIZES.length - 1];

/** Real CPU work the optimiser cannot drop: the sum is returned. */
function spin(operations: number): number {
  let sum = 0;
  for (let i = 0; i < operations; i += 1) sum = (sum + i) | 0;
  return sum;
}

/** Loop turns per millisecond on this machine now, so the workloads below cost the same everywhere. */
function turnsPerMs(): number {
  spin(2_000_000);
  const started = performance.now();
  spin(20_000_000);
  return 20_000_000 / (performance.now() - started);
}

/** A clock the workload moves itself, so a case costs no real time and has no noise. */
function virtual(cost: (size: number, call: number) => number) {
  let clock = 0;
  let calls = 0;
  const seen: number[] = [];
  return {
    seen,
    now: () => clock,
    run: (size: number) => {
      calls += 1;
      seen.push(size);
      clock += cost(size, calls);
    },
  };
}

describe('expectLinear on real work', () => {
  it('HELPER-LINEAR: passes a workload that grows with the size', () => {
    // About 2 ms at the first size and 64 ms at the largest.
    const rate = turnsPerMs();
    expect(() => expectLinear((size) => size, (size) => spin(rate * 2 * (size / LINEAR_SIZES[0])))).not.toThrow();
  });

  it('HELPER-LINEAR: fails a workload that grows with the square of the size, well before the largest size', () => {
    // About 20 ms at the first size, which would be 20 s at the largest.
    const rate = turnsPerMs();
    const seen: number[] = [];
    expect(() =>
      expectLinear(
        (size) => size,
        (size) => {
          seen.push(size);
          return spin(rate * 20 * (size / LINEAR_SIZES[0]) ** 2);
        }
      )
    ).toThrow(/superlinear/);
    // Caught at 131072 (about 320 ms) on a quiet machine; the bound leaves two more
    // steps for a loaded one, and the virtual clock below pins the exact step.
    expect(Math.max(...seen)).toBeLessThanOrEqual(LARGEST / 2);
  });
});

describe('expectLinear on a virtual clock', () => {
  const identity = (size: number) => size;

  it('HELPER-LINEAR: a linear step slower than the old fixed budget passes (1,608 ms at 1 MiB under load)', () => {
    const work = virtual((size) => (size / LARGEST) * 1608);
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).not.toThrow();
    expect(work.seen).toEqual(LINEAR_SIZES);
  });

  it('HELPER-LINEAR: n log n passes', () => {
    const work = virtual((size) => (size * Math.log2(size)) / 40_000);
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).not.toThrow();
  });

  it('HELPER-LINEAR: quadratic growth fails at the first step that can be judged', () => {
    // 4, 16, 64, 256, 1024, 4096 ms: 16 ms is the first measurable step, and 256 ms
    // is the first one at four times its size.
    const work = virtual((size) => 4 * (size / LINEAR_SIZES[0]) ** 2);
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).toThrow(
      /superlinear: 256 ms at size 262144 after 16 ms at size 65536 \(limit 181 ms\)/
    );
    expect(Math.max(...work.seen)).toBe(262_144);
  });

  it('HELPER-LINEAR: a jump at one size is not growth (141 ms after 46 ms, measured on linear code)', () => {
    // The largest input alone costs 1.8 times its share, as when it crosses a garbage-collection threshold.
    const work = virtual((size) => (size / LARGEST) * 80 * (size === LARGEST ? 1.8 : 1));
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).not.toThrow();
    expect(work.seen).toEqual(LINEAR_SIZES);
  });

  it('HELPER-LINEAR: one slow sample is not read as growth', () => {
    // The fourth call, the first run at 262144, takes five times its share.
    const work = virtual((size, call) => (size / LARGEST) * 500 * (call === 4 ? 5 : 1));
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).not.toThrow();
    expect(Math.max(...work.seen)).toBe(LARGEST);
  });

  it('HELPER-LINEAR: load that arrives between two steps is not read as growth', () => {
    // Everything from the fourth call on runs four times slower.
    const work = virtual((size, call) => (size / LARGEST) * 500 * (call >= 4 ? 4 : 1));
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).not.toThrow();
  });

  it('HELPER-LINEAR: a step over the ceiling stops the loop without a second run', () => {
    // Linear, but 100 ms at the first size: 800 ms at 262144, where the scaled ceiling is 500 ms.
    const work = virtual((size) => 100 * (size / LINEAR_SIZES[0]));
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now, ceilingMs: 2000 })).toThrow(
      /superlinear: 800 ms at size 262144 \(ceiling 500 ms\)/
    );
    expect(work.seen).toEqual([32_768, 65_536, 131_072, 262_144]);
  });

  it('HELPER-LINEAR: a first size that is already slow does not buy a run at the next one', () => {
    const work = virtual((size) => 2000 * (size / LINEAR_SIZES[0]) ** 2);
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).toThrow(
      /superlinear: 2000 ms at size 32768 \(ceiling 500 ms\)/
    );
    expect(work.seen).toEqual([32_768]);
  });

  it('HELPER-LINEAR: steps too fast to measure are not judged', () => {
    const work = virtual((size) => 0.01 * (size / LINEAR_SIZES[0]) ** 2);
    expect(() => expectLinear(identity, work.run, LINEAR_SIZES, { now: work.now })).not.toThrow();
  });
});

describe('expectLinearAsync on a virtual clock', () => {
  /** Awaited work on the virtual clock. */
  function awaited(cost: (size: number, call: number) => number) {
    const work = virtual(cost);
    // The time passes after an await, so a helper that stopped awaiting the work would see none of it.
    const run = async (size: number) => {
      await Promise.resolve();
      work.run(size);
    };
    return { ...work, make: async (size: number) => size, run };
  }

  it('HELPER-LINEAR: awaited linear work passes, also slower than the old fixed budget of 2,000 ms', async () => {
    const work = awaited((size) => (size / LARGEST) * 2400);
    await expect(expectLinearAsync(work.make, work.run, LINEAR_SIZES, { now: work.now })).resolves.toBeUndefined();
    expect(work.seen).toEqual(LINEAR_SIZES);
  });

  it('HELPER-LINEAR: awaited quadratic work fails although no run takes 2,000 ms', async () => {
    // 4, 16, 64, 256 ms. At the three sizes of the old check, 16 K to 256 K, it took 1, 16 and 256 ms and passed.
    const costs: number[] = [];
    const work = awaited((size) => costs[costs.push((size / 16_384) ** 2) - 1]);
    await expect(expectLinearAsync(work.make, work.run, LINEAR_SIZES, { now: work.now })).rejects.toThrow(
      /superlinear: 256 ms at size 262144 after 16 ms at size 65536 \(limit 181 ms\)/
    );
    expect(Math.max(...costs)).toBeLessThan(2000);
    expect(Math.max(...work.seen)).toBe(262_144);

    const old = awaited((size) => (size / 16_384) ** 2);
    await expect(expectLinearAsync(old.make, old.run, [16_384, 65_536, 262_144], { now: old.now })).rejects.toThrow(
      /superlinear: 256 ms at size 262144 after 16 ms at size 65536/
    );
  });

  it('HELPER-LINEAR: the input is made again for every run, and making it is not timed', async () => {
    let clock = 0;
    const made: number[] = [];
    const seen: number[] = [];
    // A minute for each input: over every ceiling, had it been timed.
    const make = async (size: number) => {
      made.push(size);
      clock += 60_000;
      return size;
    };
    // The fourth run, the first at 262144, takes five times its share, so two sizes are timed again.
    const run = async (size: number) => {
      seen.push(size);
      clock += (size / LARGEST) * 500 * (seen.length === 4 ? 5 : 1);
    };
    await expect(expectLinearAsync(make, run, LINEAR_SIZES, { now: () => clock })).resolves.toBeUndefined();
    expect(made).toEqual(seen);
    expect(seen).toEqual([32_768, 65_536, 131_072, 262_144, 65_536, 262_144, 65_536, 262_144, 524_288, LARGEST]);
  });
});
