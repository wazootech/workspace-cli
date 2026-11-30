/**
 * How many repositories are worked on at once. Starting git dominates a local
 * pass, and on a 47-repo workspace the gain levelled off between 4 and 8.
 */
export const REPOSITORY_CONCURRENCY = 8;

/**
 * Map `items` through `task`, at most `limit` at a time, keeping input order.
 * After a task rejects nothing new starts, and the tasks already running are
 * awaited before the first error is thrown, so no git process outlives the call.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  task: (item: T) => Promise<R>,
  limit: number = REPOSITORY_CONCURRENCY,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let failure: { error: unknown } | undefined;

  const worker = async () => {
    while (failure === undefined && next < items.length) {
      const index = next++;
      try {
        results[index] = await task(items[index]);
      } catch (error) {
        failure ??= { error };
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  if (failure !== undefined) throw failure.error;
  return results;
}
