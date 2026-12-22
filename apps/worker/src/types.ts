/** Worker 内部共享类型（对外契约以 packages/core/src/api.ts 为准） */

import type { ApiError, CompanyId } from "@hsbus/core";

/** 聚合请求里失败的单个源，最终进入 meta.partial */
export interface PartialFailure {
  company: CompanyId;
  error: ApiError;
}

/** 单个路由处理器的返回值；信封（ok/data/meta）由 app.ts 统一封装 */
export interface RouteResult {
  data: unknown;
  /** 本次数据是否全部来自本地缓存 */
  cached?: boolean;
  /** 聚合接口里失败的源；为空时不会写进 meta */
  partial?: PartialFailure[];
  /** 覆盖路由默认的 Cache-Control（目前未用到，留作逃生口） */
  cacheControl?: string;
}

/** /api/health?deep=1 的探测结果 */
export interface HealthProbe {
  company: CompanyId;
  ok: boolean;
  latencyMs: number;
  error?: ApiError;
}

/**
 * HealthData 的超集：deep=1 时多一个 probe 字段。
 * 刻意在 worker 内联扩展而不是改 core 的 api.ts（契约文件只由 Lead 维护）。
 */
export interface HealthDataWithProbe {
  name: string;
  version: string;
  time: string;
  companies: Array<{ id: CompanyId; short: string; status: string; family: string }>;
  probe?: HealthProbe[];
}
