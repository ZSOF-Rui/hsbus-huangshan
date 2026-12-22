/**
 * 适配器工厂出口。
 *
 * registry.ts 按公司 id 从这里取工厂（03/06 平台不可用，没有工厂）：
 * - 01 uni-app / 02 大道 / 04+08 恒宇（共用工厂）/ 05 休宁 MVC / 07 国朗触摸屏
 *
 * 每个工厂签名都是 `(cfg: AdapterConfig) => BusAdapter`，构造很轻，
 * 鉴权/数据都在 method 内按需懒加载。
 */
export { createUniApp01Adapter } from "./uni-app01.ts";
export { createDadao02Adapter } from "./dadao02.ts";
export { createHengyuAdapter } from "./hengyu.ts";
export { createXiuning05Adapter } from "./xiuning05.ts";
export { createGuolang07Adapter } from "./guolang07.ts";
export { createDiiing09Adapter } from "./diiing09.ts";
