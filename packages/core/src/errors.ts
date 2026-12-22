import type { CompanyId } from "./types.ts";

export type UpstreamErrorKind = "network" | "timeout" | "http" | "parse" | "schema";

export interface UpstreamErrorInit {
  company: CompanyId;
  url: string;
  kind: UpstreamErrorKind;
  status?: number;
  message: string;
  bodySnippet?: string;
  cause?: unknown;
}

/** 上游源站错误：网关据此生成错误信封，不把原始响应直接透给前端 */
export class UpstreamError extends Error {
  readonly company: CompanyId;
  readonly url: string;
  readonly kind: UpstreamErrorKind;
  readonly status?: number;
  readonly bodySnippet?: string;

  constructor(init: UpstreamErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "UpstreamError";
    this.company = init.company;
    this.url = init.url;
    this.kind = init.kind;
    if (init.status !== undefined) this.status = init.status;
    if (init.bodySnippet !== undefined) this.bodySnippet = init.bodySnippet;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      company: this.company,
      kind: this.kind,
      status: this.status,
      url: redactUrl(this.url),
      message: this.message,
      bodySnippet: this.bodySnippet,
    };
  }
}

/** 配置/参数错误（客户端 400） */
export class BadRequestError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BadRequestError";
    this.code = code;
  }
}

/** 资源不存在（404） */
export class NotFoundError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "NotFoundError";
    this.code = code;
  }
}

/** 去掉 query 里可能的敏感值，避免日志/错误响应泄露 token */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const key of ["token", "password", "Authorization", "authorization", "key", "appkey"]) {
      if (u.searchParams.has(key)) u.searchParams.set(key, "***");
    }
    return u.toString();
  } catch {
    return url;
  }
}

export function bodySnippetOf(text: string, max = 300): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
