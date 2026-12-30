/**
 * Bounded concurrency runner for VLM requests.
 *
 * Defaults to 1 so single-GPU local Ollama servers do not thrash VRAM by
 * swapping multiple large vision models concurrently.
 */

/** Run `worker` over `items` with at most `concurrency` in-flight promises,
 *  preserving input order in the returned array. */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number | undefined,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = concurrency ?? 1;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${String(concurrency)}`);
  }
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
