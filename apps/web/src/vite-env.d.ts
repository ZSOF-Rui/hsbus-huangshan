/// <reference types="vite/client" />

/**
 * 前端环境变量声明（构建时由 Vite 注入 import.meta.env）。
 *
 * 约定：任何 key 都只能来自环境变量，禁止硬编码进源码。
 */
interface ImportMetaEnv {
  /** API 网关地址；留空表示同源相对路径 /api（本地开发由 vite 反代到 127.0.0.1:8787） */
  readonly VITE_API_BASE?: string;
  /** 高德 JS API Web 端 key；缺省时地图降级为列表，不白屏 */
  readonly VITE_AMAP_KEY?: string;
  /** 高德 2021+ 新 key 配套的安全密钥（securityJsCode） */
  readonly VITE_AMAP_SECURITY_CODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  /** 高德 JS API 安全配置，必须在 JS API 脚本加载前设置 */
  _AMapSecurityConfig?: { securityJsCode: string };
}
