/** 文本/解析工具单测：JSONP、JS 字面量、HTML 实体与时间区间抽取 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { JsonpParseError, parseJsonp, unwrapJsonp } from "../../src/parse/jsonp.ts";
import { JsLiteralParseError, parseJsArray } from "../../src/parse/js-literal.ts";
import {
  decodeHtmlEntities,
  htmlToText,
  normalizePunctuation,
  normalizeWhitespace,
  parseTimeRange,
  stripBom,
} from "../../src/text.ts";

test("JSONP：裸括号 / 回调 / 纯 JSON 三种形态都能解析", () => {
  // 04/08 SumComeTimeA 实测形态
  assert.deepEqual(parseJsonp('({"Bus":"","Time":""})'), { Bus: "", Time: "" });
  assert.deepEqual(parseJsonp('test({"Bus":"6001-1","Time":"3分钟"})'), { Bus: "6001-1", Time: "3分钟" });
  assert.deepEqual(parseJsonp('{"Bus":"x","Time":"1分钟"}'), { Bus: "x", Time: "1分钟" });
  assert.deepEqual(parseJsonp("cb(  [1,2,3] ) ;"), [1, 2, 3]);
  assert.equal(unwrapJsonp('({"a":1})'), '{"a":1}');
});

test("JSONP：空响应/非法 JSON 抛 JsonpParseError", () => {
  assert.throws(() => parseJsonp("   "), JsonpParseError);
  assert.throws(() => parseJsonp("(not-json)"), JsonpParseError);
});

test("JS 数组字面量：空串=无数据，JSON/单引号/裸键都能解析", () => {
  // 恒宇 getBusList 夜间：合法空数组；页面里判空串
  assert.deepEqual(parseJsArray("[]"), []);
  assert.deepEqual(parseJsArray("   "), []);
  assert.deepEqual(parseJsArray('[{"lon":118.3,"lat":29.7,"sxx":0,"busCode":"6001-1"}]'), [
    { lon: 118.3, lat: 29.7, sxx: 0, busCode: "6001-1" },
  ]);
  assert.deepEqual(parseJsArray("[{lon:118.3,lat:29.7,sxx:0,busCode:'6001-1'},]"), [
    { lon: 118.3, lat: 29.7, sxx: 0, busCode: "6001-1" },
  ]);
});

test("JS 数组字面量：非数组/无法解析抛 JsLiteralParseError", () => {
  assert.throws(() => parseJsArray('{"a":1}'), JsLiteralParseError);
  assert.throws(() => parseJsArray("not valid ["), JsLiteralParseError);
});

test("HTML 实体解码：命名实体 + 十进制/十六进制数字实体 + 未知实体原样", () => {
  assert.equal(decodeHtmlEntities("A&amp;B &lt;x&gt; &quot;q&quot;"), 'A&B <x> "q"');
  assert.equal(decodeHtmlEntities("&#39;"), "'");
  assert.equal(decodeHtmlEntities("&#x4e2d;"), "中");
  assert.equal(decodeHtmlEntities("&nbsp;"), " ");
  assert.equal(decodeHtmlEntities("&unknownentity;"), "&unknownentity;");
});

test("htmlToText：去掉脚本/样式/注释/标签并归一空白", () => {
  const html =
    '<div class="a">  <script>var x = 1 < 2;</script> 首班时间:07:15 <span>齐云山</span><!-- 注释 --> </div>';
  assert.equal(htmlToText(html), "首班时间:07:15 齐云山");
});

test("parseTimeRange / normalizePunctuation：覆盖各源站时间文案", () => {
  // 恒宇列表页
  assert.deepEqual(parseTimeRange("07:30----15:40(null)"), { first: "07:30", last: "15:40" });
  // 休宁列表页
  assert.deepEqual(parseTimeRange("07:15—17:35(齐云山)"), { first: "07:15", last: "17:35" });
  // 无时间（恒宇 923 等 null 线路）
  assert.deepEqual(parseTimeRange("null(null)"), {});
  assert.equal(normalizePunctuation("方向:齐云山—黄山北站"), "方向:齐云山-黄山北站");
  assert.equal(normalizeWhitespace("  a \u00a0 b \u3000 c "), "a b c");
  assert.equal(stripBom("\uFEFF1 路"), "1 路");
});
