/**
 * 高德地图 JS API 2.0 加载器封装。
 *
 * Key 来源优先级：桌面版运行时注入（`window.hsbusDesktop`）→ 构建期 env（`VITE_AMAP_KEY`）。
 * 桌面构建用空 env，所以桌面版只能用用户自己填的 Key，产物里不含任何密钥；
 * 网页版没有桌面桥，继续用构建期的 Key，行为不变。
 *
 * - 有 securityJsCode 时先设置 `window._AMapSecurityConfig`，再加载脚本；
 * - 同一把 Key 只加载一次；Key 变了（用户在桌面版里换 Key）自动重新加载；
 * - 没有 Key 时由调用方降级为列表模式，这里只负责抛出一个可读错误。
 */
import type { AMapNamespace } from "./amap-types.ts";

interface DesktopBridge {
  getAmapKey?: () => { key?: string; securityCode?: string };
  openKeySettings?: () => void;
}

const ENV_KEY = (import.meta.env.VITE_AMAP_KEY ?? "").trim();
const ENV_SECURITY_CODE = (import.meta.env.VITE_AMAP_SECURITY_CODE ?? "").trim();

function bridge(): DesktopBridge | null {
  const value = (window as unknown as { hsbusDesktop?: unknown }).hsbusDesktop;
  return typeof value === "object" && value !== null ? (value as DesktopBridge) : null;
}

/** 是否运行在桌面版外壳里（网页版恒为 false，相关入口不渲染） */
export function isDesktopApp(): boolean {
  return bridge() !== null;
}

export interface AmapKeyConfig {
  key: string;
  securityCode: string;
  /** desktop = 用户在本机填写的；env = 构建期注入的 */
  source: "desktop" | "env" | "none";
}

export function resolveAmapKey(): AmapKeyConfig {
  const fromBridge = bridge()?.getAmapKey?.();
  const desktopKey = (fromBridge?.key ?? "").trim();
  if (desktopKey !== "") {
    return { key: desktopKey, securityCode: (fromBridge?.securityCode ?? "").trim(), source: "desktop" };
  }
  if (ENV_KEY !== "") return { key: ENV_KEY, securityCode: ENV_SECURITY_CODE, source: "env" };
  return { key: "", securityCode: "", source: "none" };
}

/** 是否配置了高德 key（不暴露 key 本身，只给 UI 判断降级） */
export function hasAmapKey(): boolean {
  return resolveAmapKey().key !== "";
}

/** 打开桌面版的 Key 配置窗口；网页版没有这个入口，返回 false 让调用方隐藏按钮 */
export function requestKeySettings(): boolean {
  const open = bridge()?.openKeySettings;
  if (typeof open !== "function") return false;
  open();
  return true;
}

interface AmapLoaderLike {
  load: (options: { key: string; version?: string; plugins?: string[] }) => Promise<AMapNamespace>;
}

/** loader 包是 UMD 产物，兼容具名导出 / default 导出两种 interop 形态 */
function resolveLoader(mod: unknown): AmapLoaderLike | null {
  if (typeof mod !== "object" || mod === null) return null;
  const record = mod as { load?: unknown; default?: unknown };
  if (typeof record.load === "function") return mod as AmapLoaderLike;
  if (typeof record.default === "object" && record.default !== null) {
    const inner = record.default as { load?: unknown };
    if (typeof inner.load === "function") return record.default as AmapLoaderLike;
  }
  return null;
}

let loadingPromise: Promise<AMapNamespace> | null = null;
let loadingForKey = "";

export function loadAmap(): Promise<AMapNamespace> {
  const { key, securityCode } = resolveAmapKey();
  if (key === "") return Promise.reject(new Error("未配置高德地图 key"));
  if (loadingPromise && loadingForKey === key) return loadingPromise;
  loadingForKey = key;
  loadingPromise = (async () => {
    if (securityCode !== "") {
      window._AMapSecurityConfig = { securityJsCode: securityCode };
    }
    const mod: unknown = await import("@amap/amap-jsapi-loader");
    const loader = resolveLoader(mod);
    if (!loader) throw new Error("高德 JS API 加载器不可用");
    return loader.load({ key, version: "2.0" });
  })().catch((error: unknown) => {
    // 加载失败后允许下一次重试
    loadingPromise = null;
    loadingForKey = "";
    throw error instanceof Error ? error : new Error(String(error));
  });
  return loadingPromise;
}
