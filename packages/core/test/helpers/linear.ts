/** Doubling sizes from 32 K to 1 M characters. */
export const LINEAR_SIZES = [32_768, 65_536, 131_072, 262_144, 524_288, 1_048_576];

/**
 * Grows the input step by step and stops at the first step over budget, so a
 * superlinear scan fails in seconds instead of hanging the run at the largest size
 * (a test timeout cannot interrupt a synchronous regex).
 */
export function expectLinear<T>(
  make: (size: number) => T,
  run: (input: T) => unknown,
  sizes: readonly number[] = LINEAR_SIZES,
  budgetMs = 1500
): void {
  for (const size of sizes) {
    const input = make(size);
    const started = performance.now();
    run(input);
    const ms = performance.now() - started;
    if (ms > budgetMs) {
      throw new Error(`superlinear: ${ms.toFixed(0)} ms at size ${size} (budget ${budgetMs} ms)`);
    }
  }
}
