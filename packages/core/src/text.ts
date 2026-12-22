/**
 * HTML / 文本小工具（零依赖，Workers 与 Node 都能跑）。
 *
 * 为什么不引 cheerio/jsdom：4 个源站里只有恒宇（04/08）和休宁（05）需要解析 HTML，
 * 页面结构固定且简单，用「锚点 + 正则」足够；引入 DOM 解析库会把 Workers 包体积和冷启动拉高，
 * 且 05 每次请求 40KB、04 每次 47KB，全量建树反而浪费 CPU。正则解析的脆弱性由 fixture 单测兜底。
 */

/** 常见命名实体（页面里实际出现过的 + 常用几个） */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  middot: "·",
  times: "×",
  divide: "÷",
  plusmn: "±",
  deg: "°",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  laquo: "«",
  raquo: "»",
  yen: "¥",
};

/** HTML 实体解码：命名实体 + 十进制/十六进制数字实体；未知实体原样保留 */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body];
    return named === undefined ? match : named;
  });
}

/** 去掉 HTML 注释（`<!-- ... -->`），05 的页面里有大段注释掉的旧结构 */
export function stripHtmlComments(input: string): string {
  return input.replace(/<!--[\s\S]*?-->/g, "");
}

/** 去掉 script/style 块（内容不是给人看的，且可能含 `<` 干扰后续解析） */
export function stripScriptAndStyle(input: string): string {
  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
}

/** 去掉所有标签，保留文本（不做实体解码） */
export function stripTags(input: string): string {
  return input.replace(/<[^>]*>/g, " ");
}

/** 空白归一：连续空白（含 `&nbsp;` 解码后的空格、全角空格）压成一个半角空格并 trim */
export function normalizeWhitespace(input: string): string {
  return input.replace(/[\s\u00a0\u3000]+/g, " ").trim();
}

/** HTML 片段 → 纯文本（去脚本/样式/注释/标签 + 实体解码 + 空白归一） */
export function htmlToText(html: string): string {
  const withoutScripts = stripScriptAndStyle(stripHtmlComments(html));
  return normalizeWhitespace(decodeHtmlEntities(stripTags(withoutScripts)));
}

/** 去掉 UTF-8 BOM（05 的页面正文里出现过 U+FEFF） */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** 全角冒号/横线等归一，便于解析源站中文文案 */
export function normalizePunctuation(input: string): string {
  return input
    .replace(/：/g, ":")
    .replace(/[，、]/g, ",")
    .replace(/[—–~～]+/g, "-")
    .replace(/\u3000/g, " ");
}

/** 正则元字符转义（拼 `new RegExp` 用） */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 解析源站时间区间文案。
 * 覆盖：`07:30----15:40(null)`、`06:20—15:35`、`07:15—17:35(齐云山)`，
 * 也覆盖 `null(null)` / 空值（返回 undefined，不编造时间）。
 */
export function parseTimeRange(text: string): { first?: string; last?: string } {
  // 源站横线五花八门：`07:30----15:40`、`06:20—15:35`、`07:15～17:35`
  const normalized = text.replace(/[—–－~～]/g, "-");
  const match = /(\d{1,2}:\d{2})\s*-+\s*(\d{1,2}:\d{2})/.exec(normalized);
  if (!match) return {};
  const first = match[1];
  const last = match[2];
  const result: { first?: string; last?: string } = {};
  if (first !== undefined) result.first = first;
  if (last !== undefined) result.last = last;
  return result;
}
