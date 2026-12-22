/**
 * @hsbus/core —— 黄山市公交聚合项目的共享内核
 *
 * 职责：
 * 1. 统一数据模型（types.ts）与 API 契约（api.ts）
 * 2. 6 个厂商家族适配器（providers/）：01 uni-app / 02 大道 / 04+08 恒宇 / 05 休宁 MVC / 07 国朗 / 09 diiing
 * 3. 通用工具：坐标系转换、TTL 缓存、HTTP 封装、错误类型
 *
 * 该包无第三方依赖：Node 22.6+/Cloudflare Workers 都能直接跑 TS 源码。
 */

export * from "./types.ts";
export * from "./api.ts";
export * from "./errors.ts";
export * from "./coord.ts";
export * from "./cache.ts";
export * from "./adapter.ts";
export * from "./fetch-types.ts";
export * from "./companies.ts";
export * from "./registry.ts";
export * from "./http.ts";
export * from "./prediction/geometry.ts";
export * from "./prediction/time.ts";
export * from "./prediction/trips.ts";
export * from "./prediction/model.ts";
export * from "./prediction/eta.ts";
export type * from "./prediction/types.ts";
