import { vi } from 'vitest';

/** Doubling sizes from 32 K to 1 M characters. */
export const LINEAR_SIZES = [32_768, 65_536, 131_072, 262_144, 524_288, 1_048_576];

// Below this the timer and the JIT decide a ratio, not the code under test.
const MEASURABLE_MS = 15;
// A step is compared with one at a quarter of its size or less. Over one doubling
// linear code can triple by itself (141 ms after 46 ms, measured: the larger input
// crossed a garbage-collection threshold); over two, linear work is 4 times and
// quadratic work 16 times.
const MIN_SPAN = 4;
// Time may grow as size^1.75: 11.3 times over two doublings.
const MAX_EXPONENT = 1.75;
const CONFIRM_RUNS = 2;
// The ceiling shrinks with the size, down to this: a small input that is already
// slow must not buy a run at the next size.
const CEILING_FLOOR_MS = 500;

// A linear case that takes 2 s alone takes several times that on a busy machine,
// and the default 5 s test timeout would fail it for being slow, not superlinear.
vi.setConfig({ testTimeout: 120_000 });

export interface LinearOptions {
  /**
   * Backstop at the largest size, scaled down in proportion for the smaller ones.
   * A step over it ends the loop whatever the growth; it is not the linearity check.
   */
  ceilingMs?: number;
  /** Clock in milliseconds; the helper's own tests pass a virtual one. */
  now?: () => number;
}

/**
 * The judgement shared by both helpers: yields the size to time next and takes the
 * milliseconds that run took. Throws at the first step that is too slow or grew too fast.
 */
function* judgeGrowth(sizes: readonly number[], ceilingMs: number): Generator<number, void, number> {
  const largest = sizes[sizes.length - 1];
  const steps: Array<{ size: number; ms: number }> = [];
  for (const size of sizes) {
    let ms = yield size;
    const ceiling = Math.max(CEILING_FLOOR_MS, (ceilingMs * size) / largest);
    if (ms > ceiling) {
      throw new Error(`superlinear: ${ms.toFixed(0)} ms at size ${size} (ceiling ${ceiling.toFixed(0)} ms)`);
    }
    const earlier = steps.findLast((step) => step.size * MIN_SPAN <= size && step.ms >= MEASURABLE_MS);
    if (earlier) {
      const factor = (size / earlier.size) ** MAX_EXPONENT;
      if (ms > earlier.ms * factor) {
        // Confirm before failing: time both sizes again, back to back and keeping the
        // fastest run, so one slow sample or load that arrived between the two steps
        // is not read as growth.
        let base = Infinity;
        for (let attempt = 0; attempt < CONFIRM_RUNS; attempt += 1) {
          base = Math.min(base, yield earlier.size);
          ms = Math.min(ms, yield size);
        }
        if (base >= MEASURABLE_MS && ms > base * factor) {
          throw new Error(
            `superlinear: ${ms.toFixed(0)} ms at size ${size} after ${base.toFixed(0)} ms at size ${earlier.size} ` +
              `(limit ${(base * factor).toFixed(0)} ms)`
          );
        }
      }
    }
    steps.push({ size, ms });
  }
}

/**
 * Grows the input step by step and fails at the first step whose time grew clearly
 * faster than its size, so a superlinear scan fails in seconds instead of hanging
 * the run at the largest size (a test timeout cannot interrupt a synchronous regex).
 * Growth is judged between two steps, never one step against a fixed budget: machine
 * load slows both steps alike. It takes one measurable step and a later one four
 * times its size, so work that only becomes measurable at the last two sizes is not
 * judged. Sizes must ascend.
 */
export function expectLinear<T>(
  make: (size: number) => T,
  run: (input: T) => unknown,
  sizes: readonly number[] = LINEAR_SIZES,
  options: LinearOptions = {}
): void {
  const { ceilingMs = 10_000, now = () => performance.now() } = options;
  const inputs = new Map<number, T>();
  const judge = judgeGrowth(sizes, ceilingMs);
  for (let step = judge.next(); !step.done; ) {
    const size = step.value;
    if (!inputs.has(size)) {
      inputs.set(size, make(size));
    }
    const input = inputs.get(size) as T;
    const started = now();
    run(input);
    step = judge.next(now() - started);
  }
}

/**
 * The same judgement for work that is awaited, such as a build of a directory. `make`
 * runs before every timed run and outside the timing, also for a size timed before:
 * a build writes into its input, so a second run on the same one would do less work.
 */
export async function expectLinearAsync<T>(
  make: (size: number) => T | Promise<T>,
  run: (input: T) => Promise<unknown>,
  sizes: readonly number[] = LINEAR_SIZES,
  options: LinearOptions = {}
): Promise<void> {
  const { ceilingMs = 10_000, now = () => performance.now() } = options;
  const judge = judgeGrowth(sizes, ceilingMs);
  for (let step = judge.next(); !step.done; ) {
    const input = await make(step.value);
    const started = now();
    await run(input);
    step = judge.next(now() - started);
  }
}
