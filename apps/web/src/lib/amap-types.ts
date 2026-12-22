/**
 * 高德 JS API 2.0 的最小类型声明。
 *
 * 官方 npm 包 `@amap/amap-jsapi-loader` 的 `load()` 只声明为 `Promise<any>`，
 * 直接在业务代码里用它会让整条地图链路失去类型保护；这里按「本项目实际用到」
 * 的 API 补一份结构化类型：只覆盖 Map / Polyline / Marker / InfoWindow，够用即可。
 */

/** 高德接受的经纬度元组：[经度, 纬度]（GCJ-02） */
export type LngLatTuple = [number, number];

export interface AMapMapOptions {
  zoom?: number;
  center?: LngLatTuple;
  viewMode?: "2D" | "3D";
  resizeEnable?: boolean;
  mapStyle?: string;
}

export interface AMapMap {
  add(overlay: unknown): void;
  remove(overlay: unknown): void;
  setZoom(zoom: number): void;
  setCenter(center: LngLatTuple): void;
  /** 同时设置缩放与中心（车辆聚焦用，避免 setCenter/setZoom 顺序问题） */
  setZoomAndCenter?(zoom: number, center: LngLatTuple): void;
  /** 自动缩放至覆盖全部覆盖物的视野 */
  setFitView(overlays?: unknown[], immediately?: boolean, avoid?: number[]): void;
  destroy(): void;
  resize(): void;
}

export interface AMapPolylineOptions {
  path: LngLatTuple[];
  strokeColor?: string;
  strokeWeight?: number;
  strokeOpacity?: number;
  lineJoin?: "miter" | "round" | "bevel";
  lineCap?: "butt" | "round" | "square";
  /** 是否显示方向箭头 */
  showDir?: boolean;
  isOutline?: boolean;
  outlineColor?: string;
  borderWeight?: number;
}

export interface AMapPolyline {
  setPath(path: LngLatTuple[]): void;
  show(): void;
  hide(): void;
}

export interface AMapMarkerOptions {
  position: LngLatTuple;
  /** 自定义图标：这里统一用 HTML content，方便按方向/公司配色 */
  content?: string | HTMLElement;
  title?: string;
  zIndex?: number;
}

export interface AMapMarker {
  on(event: "click", handler: () => void): void;
  setPosition(position: LngLatTuple): void;
  setMap(map: AMapMap | null): void;
  /** 替换自定义图标 HTML（车辆聚焦高亮用） */
  setContent(content: string | HTMLElement): void;
}

export interface AMapInfoWindowOptions {
  content?: string | HTMLElement;
  isCustom?: boolean;
  /** 打开时是否自动平移地图让窗口可见；车辆聚焦时关掉，避免和 setZoomAndCenter 打架 */
  autoMove?: boolean;
}

export interface AMapInfoWindow {
  open(map: AMapMap, position: LngLatTuple): void;
  close(): void;
  setContent(content: string | HTMLElement): void;
  /** 移动气泡锚点（轮询刷新车辆位置时用，避免每次都重新 open） */
  setPosition?(position: LngLatTuple): void;
  /** 用户点 X 关掉气泡后返回 false；轮询靠它判断还要不要续期内容 */
  getIsOpen?(): boolean;
}

export interface AMapNamespace {
  Map: new (container: HTMLElement, options?: AMapMapOptions) => AMapMap;
  Polyline: new (options: AMapPolylineOptions) => AMapPolyline;
  Marker: new (options: AMapMarkerOptions) => AMapMarker;
  InfoWindow: new (options?: AMapInfoWindowOptions) => AMapInfoWindow;
}
