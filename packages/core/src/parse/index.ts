/** 解析器统一出口（JSONP / JS 字面量） */
export { JsonpParseError, parseJsonp, unwrapJsonp } from "./jsonp.ts";
export { JsLiteralParseError, jsLiteralToJson, parseJsArray } from "./js-literal.ts";
