/**
 * 统一 API 错误类型。
 *
 * 单独成模块（不放在 api.ts 里）是因为 api.ts 读 `import.meta.env`、依赖浏览器环境，
 * 而展示层（format.ts）和 node --test 只需要 `instanceof ApiError` 这个判定。
 */
import type { ApiError as ApiErrorPayload, ApiMeta } from "@hsbus/core/api";
import type { CompanyId } from "@hsbus/core/types";

export type ApiErrorCode = ApiErrorPayload["code"];

interface ApiErrorOptions {
  code: ApiErrorCode;
  status?: number;
  company?: CompanyId;
  upstreamKind?: string;
  upstreamStatus?: number;
  meta?: ApiMeta;
}

/** 统一的 API 错误类型：UI 只需要判断 `instanceof ApiError` */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status?: number;
  readonly company?: CompanyId;
  readonly upstreamKind?: string;
  readonly upstreamStatus?: number;
  readonly meta?: ApiMeta;

  constructor(message: string, options: ApiErrorOptions) {
    super(message);
    this.name = "ApiError";
    this.code = options.code;
    if (options.status !== undefined) this.status = options.status;
    if (options.company !== undefined) this.company = options.company;
    if (options.upstreamKind !== undefined) this.upstreamKind = options.upstreamKind;
    if (options.upstreamStatus !== undefined) this.upstreamStatus = options.upstreamStatus;
    if (options.meta !== undefined) this.meta = options.meta;
  }

  static fromPayload(payload: ApiErrorPayload, meta?: ApiMeta, status?: number): ApiError {
    return new ApiError(payload.message || "网关返回错误", {
      code: payload.code ?? "INTERNAL",
      ...(payload.company !== undefined ? { company: payload.company } : {}),
      ...(payload.upstreamKind !== undefined ? { upstreamKind: payload.upstreamKind } : {}),
      ...(payload.upstreamStatus !== undefined ? { upstreamStatus: payload.upstreamStatus } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(meta !== undefined ? { meta } : {}),
    });
  }
}
