/**
 * JSONP / 包裹式 JSON 解析（恒宇 SumComeTimeA）。
 *
 * 实测恒宇（04/08）的 SumComeTimeA 返回三种形态：
 * - 不带 callback：`({"Bus":"","Time":""})`  —— 外层裸括号，不是合法 JSON
 * - 带 callback：`test({"Bus":"","Time":""})` —— 典型 JSONP
 * - 也可能是纯 JSON：`{"Bus":"","Time":""}`（保留兼容，未实测）
 *
 * 页面里用 `$.getJSON(...)` 解析，所以服务端同时接受 JSONP/裸 JSON 两种写法。
 */

/** 解析失败时抛这个错误，适配器统一翻译成 UpstreamError(kind=parse) */
export class JsonpParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsonpParseError";
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 从 JSONP 文本中取出 JSON 主体：
 * 1. `cb(...)` / `a.b(...)` → 括号内的部分
 * 2. `(...)` → 去掉最外层括号
 * 3. 其余原样（按普通 JSON 处理）
 */
export function unwrapJsonp(text: string): string {
  const clean = stripBom(text).trim();
  if (clean === "") throw new JsonpParseError("JSONP 响应为空");

  // 回调函数形态：标识符 + 可选 . 成员 + ( ... )，允许结尾分号
  const callback = /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*\s*\(([\s\S]*)\)\s*;?$/.exec(clean);
  if (callback && callback[1] !== undefined) return callback[1].trim();

  // 裸括号包裹：({"Bus":"","Time":""})
  if (clean.startsWith("(") && clean.endsWith(")")) {
    return clean.slice(1, -1).trim();
  }
  return clean;
}

/** 解析 JSONP/裸括号 JSON；失败抛 JsonpParseError */
export function parseJsonp<T>(text: string): T {
  const body = unwrapJsonp(text);
  if (body === "") throw new JsonpParseError("JSONP 响应内部为空");
  try {
    return JSON.parse(body) as T;
  } catch (cause) {
    throw new JsonpParseError(
      `JSONP 内部不是合法 JSON：${body.slice(0, 120)}${body.length > 120 ? "…" : ""}`,
    );
  }
}
