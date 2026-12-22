import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryTtlCache, NullCache, TTL } from "../src/cache.ts";

test("TTL 到期后不再返回缓存值", async () => {
  let now = 1_000_000;
  const cache = new MemoryTtlCache({ now: () => now });
  await cache.set("k", { v: 1 }, 10);
  assert.deepEqual(await cache.get("k"), { v: 1 });
  now += 9_999;
  assert.deepEqual(await cache.get("k"), { v: 1 });
  now += 2;
  assert.equal(await cache.get("k"), undefined);
});

test("memo 命中缓存，不重复回源", async () => {
  const cache = new MemoryTtlCache();
  let calls = 0;
  const load = async () => ({ n: ++calls });
  assert.deepEqual(await cache.memo("m", { ttlSeconds: 60 }, load), { n: 1 });
  assert.deepEqual(await cache.memo("m", { ttlSeconds: 60 }, load), { n: 1 });
  assert.equal(calls, 1);
});

test("memo force 跳过缓存（refresh=1 语义）", async () => {
  const cache = new MemoryTtlCache();
  let calls = 0;
  const load = async () => ({ n: ++calls });
  await cache.memo("m", { ttlSeconds: 60 }, load);
  const forced = await cache.memo("m", { ttlSeconds: 60, force: true }, load);
  assert.equal(forced.n, 2);
  assert.equal(calls, 2);
});

test("memo 并发只回源一次（单飞），且错误不缓存", async () => {
  const cache = new MemoryTtlCache();
  let calls = 0;
  let release!: (v: number) => void;
  const gate = new Promise<number>((resolve) => {
    release = resolve;
  });
  const load = async () => {
    calls++;
    return gate;
  };
  const a = cache.memo("same", { ttlSeconds: 60 }, load);
  const b = cache.memo("same", { ttlSeconds: 60 }, load);
  release(42);
  assert.deepEqual(await Promise.all([a, b]), [42, 42]);
  assert.equal(calls, 1);

  let failCalls = 0;
  await assert.rejects(
    cache.memo("bad", { ttlSeconds: 60 }, async () => {
      failCalls++;
      throw new Error("boom");
    }),
  );
  await assert.rejects(
    cache.memo("bad", { ttlSeconds: 60 }, async () => {
      failCalls++;
      throw new Error("boom");
    }),
  );
  assert.equal(failCalls, 2, "失败不应留下缓存，应重新回源");
});

test("delete / clear 生效", async () => {
  const cache = new MemoryTtlCache();
  await cache.set("a", 1, 60);
  await cache.delete("a");
  assert.equal(await cache.get("a"), undefined);
  await cache.set("b", 2, 60);
  cache.clear();
  assert.equal(await cache.get("b"), undefined);
});

test("NullCache 永远 miss（用于禁用缓存的场景）", async () => {
  const cache = new NullCache();
  await cache.set("x", 1, 60);
  assert.equal(await cache.get("x"), undefined);
});

test("TTL 常量符合对源站友好的约定（实时 ≤15s）", () => {
  assert.ok(TTL.vehicles <= 10, "实时车辆缓存不能太久");
  assert.ok(TTL.arrivals <= 15);
  assert.ok(TTL.lines >= 600, "静态线路表可以缓存久一点");
  assert.ok(TTL.token >= 300);
});
