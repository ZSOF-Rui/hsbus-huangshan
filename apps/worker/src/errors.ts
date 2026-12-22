/**
 * Worker 侧补充的错误类型。
 *
 * core 的 `errors.ts` 已经覆盖「上游错误 / 400 / 404」三种，这里只补两种网关专属错误：
 * - `UnsupportedError`：公司不可用（404）或能力缺失（501），例如 05 没有 vehicles、
 *   某源没有 searchStations。区分 404/501 是为了让前端能区分「源站停了」和「这个源不支持该查询」。
 * - `RequestTimeoutError`：请求级总预算（默认 12s）耗尽，统一映射 504 TIMEOUT。
 */

/** 能力/公司不支持：404 = 公司或资源不可用；501 = 适配器能力缺失 */
export class UnsupportedError extends Error {
  readonly httpStatus: 404 | 501;

  constructor(httpStatus: 404 | 501, message: string) {
    super(message);
    this.name = "UnsupportedError";
    this.httpStatus = httpStatus;
  }
}

/** 请求级超时（网关总预算），映射 504 + code TIMEOUT */
export class RequestTimeoutError extends Error {
  constructor(message = "请求超时") {
    super(message);
    this.name = "RequestTimeoutError";
  }
}

/**
 * 方法不允许：HTTP 405。
 * ApiError.code 枚举里没有 METHOD_NOT_ALLOWED，按「客户端用法错误」归入 BAD_REQUEST，
 * 但 HTTP 状态码必须是 405（API 契约要求），所以单独建类而不是复用 BadRequestError（会变 400）。
 */
export class MethodNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MethodNotAllowedError";
  }
}

/**
 * 给 promise 套上「信号 deadline」。
 *
 * 为什么需要：适配器内部会把 ctx.signal 透给 fetch，但万一某个适配器忘了透传、
 * 或某个 HTML 解析卡在 CPU 上，网关仍要在超时点回 504，而不是让 Workers 请求悬着。
 * 原 promise 后续的拒绝会被挂上的 handler 吃掉，避免 unhandledRejection。
 */
export function withDeadline<T>(task: Promise<T>, signal: AbortSignal, message = "请求超时"): Promise<T> {
  if (signal.aborted) {
    task.catch(() => undefined);
    return Promise.reject(new RequestTimeoutError(message));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new RequestTimeoutError(message));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    task.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(cause);
      },
    );
  });
}
