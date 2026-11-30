import { test } from "node:test";
import assert from "node:assert/strict";
import { mapConcurrent, REPOSITORY_CONCURRENCY } from "@/pool.ts";
import { assertRejects } from "./helpers.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tracks how many tasks run at once. */
function gauge() {
  const seen = { running: 0, peak: 0, started: [] as number[] };
  const task = async (item: number, ms = 5) => {
    seen.started.push(item);
    seen.peak = Math.max(seen.peak, ++seen.running);
    await wait(ms);
    seen.running--;
    return item * 10;
  };
  return { seen, task };
}

const range = (length: number) => Array.from({ length }, (_, i) => i);

test("mapConcurrent keeps input order when tasks finish out of order", async () => {
  const { task } = gauge();
  const results = await mapConcurrent(range(6), (i) => task(i, (6 - i) * 4), 6);
  assert.deepEqual(results, [0, 10, 20, 30, 40, 50]);
});

test("mapConcurrent runs up to the limit and no further", async () => {
  const { seen, task } = gauge();
  await mapConcurrent(range(10), (i) => task(i), 3);
  assert.deepEqual(seen.peak, 3);
  assert.deepEqual(seen.started.length, 10);
});

test("mapConcurrent defaults to the repository concurrency", async () => {
  const { seen, task } = gauge();
  await mapConcurrent(range(REPOSITORY_CONCURRENCY * 2), (i) => task(i));
  assert.deepEqual(seen.peak, REPOSITORY_CONCURRENCY);
});

test("mapConcurrent handles an empty list", async () => {
  assert.deepEqual(await mapConcurrent([], () => Promise.resolve(1)), []);
});

test("after a failure nothing new starts and running tasks finish first", async () => {
  const { seen, task } = gauge();
  await assertRejects(
    () =>
      mapConcurrent(
        range(10),
        async (i) => {
          if (i === 1) throw new Error("boom");
          return await task(i, 15);
        },
        3,
      ),
    Error,
    "boom",
  );
  // Items 0 and 2 were already running; 3 onwards never started.
  assert.deepEqual(seen.started.sort(), [0, 2]);
  assert.deepEqual(seen.running, 0);
});
