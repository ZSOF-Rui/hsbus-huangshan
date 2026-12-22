/**
 * JS 字面量解析（恒宇 BusRefreshAction!getBusList 的返回值）。
 *
 * 实测（deep night）：`[]` 或空串（0 字节）。
 * 页面里用 `eval(xmlhttp.responseText)` 解析，说明有车时返回的是 JS 数组字面量，
 * 形如 `[{lon:118.33, lat:29.71, sxx:0, busCode:"6001-1"}]` —— **键可能不带引号**，
 * 不是严格 JSON。这里做「先 JSON、后宽松字面量」两段解析，绝不使用 eval/new Function
 * （源站内容不可信，Worker 里 eval 会被 CSP/安全审计拒绝）。
 */

/** 解析失败时抛这个错误，适配器统一翻译成 UpstreamError(kind=parse) */
export class JsLiteralParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsLiteralParseError";
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 把「JS 对象字面量」尽量转成 JSON：
 * - 裸键 `{lon:1}` → `{"lon":1}`
 * - 单引号字符串 `'x'` → `"x"`
 * - 尾逗号 `[1,2,]` → `[1,2]`
 *
 * 只做这几种无歧义替换；遇到函数、变量、注释等真 JS 语法直接失败（这类响应不该出现）。
 */
export function jsLiteralToJson(text: string): string {
  let out = stripBom(text).trim();

  // 去掉 // 行注释（字符串内的 // 在公交数据里不会出现，处理前先按引号分段更稳，但这里数据极简）
  out = out.replace(/\/\/[^\n\r]*/g, " ");

  // 单引号字符串 → JSON 双引号字符串
  out = out.replace(/'((?:[^'\\]|\\.)*)'/g, (_match, inner: string) => {
    const unescaped = inner
      .replace(/\\'/g, "'")
      .replace(/"/g, '\\"');
    return `"${unescaped}"`;
  });

  // 裸键 → 带引号键：{ lon: / , lat:
  out = out.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":');

  // 尾逗号
  out = out.replace(/,\s*([}\]])/g, "$1");

  return out;
}

/**
 * 解析数组字面量。空串按「无数据」处理返回 []（恒宇 getBusList 深夜会返回 0 字节空串；
 * 当前实测是 `[]`，两种都兼容）。
 */
export function parseJsArray(text: string): unknown[] {
  const clean = stripBom(text).trim();
  if (clean === "") return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(clean);
  } catch {
    const normalized = jsLiteralToJson(clean);
    try {
      parsed = JSON.parse(normalized);
    } catch (cause) {
      throw new JsLiteralParseError(
        `源站返回的 JS 数组字面量无法解析：${clean.slice(0, 160)}${clean.length > 160 ? "…" : ""}`,
      );
    }
  }

  if (!Array.isArray(parsed)) {
    throw new JsLiteralParseError("源站返回的 JS 字面量不是数组");
  }
  return parsed;
}
