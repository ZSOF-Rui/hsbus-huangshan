/**
 * 高德地图面板。
 *
 * 三种降级路径（都不白屏、不抛错）：
 * 1. 没有 VITE_AMAP_KEY → 提示如何配置 + 站点列表照常可用；
 * 2. 线路没有有效坐标（源站不下发，离线坐标表也没补上，point 为 0,0 或 NaN）→ 说明原因并只留站点列表，不打点；
 * 3. JS API 加载失败 → 显示错误和重试按钮，其余界面不受影响。
 *
 * 坐标约定：网关已统一为 GCJ-02，这里直接传给高德，不做二次纠偏。
 * 车辆聚焦：卡片点击传 focusVehicleId/focusToken，地图 setCenter/setZoom 并弹 InfoWindow 高亮；
 * 反过来点地图上的车辆也会通知父组件选中对应卡片。
 * 气泡与卡片同源：InfoWindow 一旦打开就跟着每一帧车辆数据重绘（见 effect 5），
 * 否则会出现卡片已刷新到下一站、气泡还停在上一帧的自相矛盾。
 */
import { useEffect, useRef, useState } from "react";
import type { CompanyId, LineDetail, Vehicle } from "@hsbus/core/types";
import type { AMapInfoWindow, AMapMap, AMapMarker, AMapNamespace, LngLatTuple } from "../lib/amap-types.ts";
import { hasAmapKey, isDesktopApp, loadAmap, requestKeySettings } from "../lib/amap-loader.ts";
import { directionArrow, directionClass, escapeHtml, isValidGeoPoint } from "../lib/format.ts";
import { vehicleInfoHtml, vehiclePlateLabel } from "../lib/vehicle.ts";

type MapStatus = "no-key" | "no-coords" | "loading" | "ready" | "error";

/** 最近一次聚焦操作的来源：地图标记本来就在视野里，不需要再把地图拉到 16 级 */
export type FocusOrigin = "card" | "map";

interface MapPanelProps {
  company: CompanyId;
  line: LineDetail;
  vehicles: Vehicle[];
  /** 需要在地图上聚焦/高亮的车辆 id（来自车辆卡片点击） */
  focusVehicleId?: string | null;
  /** 每次点击都自增：重复点同一辆车时 id 不变，靠它才能再次触发聚焦 */
  focusToken?: number;
  focusOrigin?: FocusOrigin;
  /** 点击地图上的车辆标记：反向选中右侧车辆卡片 */
  onFocusVehicle?: (vehicle: Vehicle) => void;
}

/** 车辆 Marker 的 HTML：方向配色 + 聚焦高亮 + 小号车牌标签 */
function vehicleMarkerHtml(vehicle: Vehicle, focused: boolean): string {
  // 车牌口径与车辆卡片一致（vehiclePlateLabel），否则地图上写 hz008、卡片写「车号 hz008」会被当成两台车
  const label = escapeHtml(vehiclePlateLabel(vehicle).slice(0, 12));
  const classes = `amap-vehicle-marker ${directionClass(vehicle.direction)}${focused ? " is-focused" : ""}`;
  const arrow = directionArrow(vehicle.direction);
  return `<div class="${classes}"><span class="amap-vehicle-arrow">${arrow}</span>${
    label ? `<span class="amap-vehicle-plate">${label}</span>` : ""
  }</div>`;
}

export function MapPanel({
  company,
  line,
  vehicles,
  focusVehicleId = null,
  focusToken = 0,
  focusOrigin = "card",
  onFocusVehicle,
}: MapPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<AMapMap | null>(null);
  const amapRef = useRef<AMapNamespace | null>(null);
  const infoWindowRef = useRef<AMapInfoWindow | null>(null);
  /** 车辆 id → marker/坐标，车辆卡片点击后用于 setCenter/InfoWindow */
  const vehicleMarkerRef = useRef<Map<string, { marker: AMapMarker; position: LngLatTuple; vehicle: Vehicle }>>(
    new Map(),
  );
  /** 当前 InfoWindow 展示的车辆 id：轮询刷新时按它把气泡内容换成同一帧的数据 */
  const openVehicleIdRef = useRef<string | null>(null);
  /** 上次已居中聚焦的那一次点击（focusToken），避免每次轮询刷新都把地图拉回该车 */
  const lastCenteredRef = useRef<number | null>(null);

  const mappedStations = (line.stations ?? []).filter((station) => isValidGeoPoint(station.point));
  const polylinePoints = (line.polyline ?? []).filter((point) => isValidGeoPoint(point));
  const hasCoords = mappedStations.length > 0 || polylinePoints.length >= 2;
  /** 无坐标的站不在图上打点，站序看起来会跳号；提前说清，免得被当成漏站 */
  const skippedStations = (line.stations ?? []).length - mappedStations.length;

  const [status, setStatus] = useState<MapStatus>(() => {
    // 数据源本身没有坐标时，「该源不提供坐标」比「未配置 key」更准确，优先展示
    if (!hasCoords) return "no-coords";
    if (!hasAmapKey()) return "no-key";
    return "loading";
  });
  const [errorText, setErrorText] = useState<string>("");
  const [mapReady, setMapReady] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  // 1) 加载 JS API 并创建地图实例
  useEffect(() => {
    if (!hasCoords) {
      setStatus("no-coords");
      return;
    }
    if (!hasAmapKey()) {
      setStatus("no-key");
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    setStatus("loading");
    setErrorText("");
    loadAmap()
      .then((amap) => {
        if (disposed || !containerRef.current) return;
        amapRef.current = amap;
        const map = new amap.Map(containerRef.current, { zoom: 13, viewMode: "2D", resizeEnable: true });
        mapRef.current = map;
        setStatus("ready");
        setMapReady(true);
      })
      .catch((error: unknown) => {
        if (disposed) return;
        setStatus("error");
        setErrorText(error instanceof Error ? error.message : "高德地图加载失败");
      });
    return () => {
      disposed = true;
      const map = mapRef.current;
      mapRef.current = null;
      amapRef.current = null;
      infoWindowRef.current = null;
      openVehicleIdRef.current = null;
      lastCenteredRef.current = null;
      vehicleMarkerRef.current.clear();
      if (map) {
        try {
          map.destroy();
        } catch {
          /* 地图已销毁时忽略 */
        }
      }
    };
  }, [hasCoords, reloadToken]);

  // 2) 画线路折线 + 站点 Marker，并自动缩放到线路范围
  useEffect(() => {
    const amap = amapRef.current;
    const map = mapRef.current;
    if (!mapReady || !amap || !map) return;
    const path: LngLatTuple[] = polylinePoints.map((point) => [point.lng, point.lat]);
    const overlays: unknown[] = [];

    if (path.length >= 2) {
      const polyline = new amap.Polyline({
        path,
        strokeColor: "#1f6feb",
        strokeWeight: 6,
        strokeOpacity: 0.9,
        lineJoin: "round",
        lineCap: "round",
        showDir: true,
        isOutline: true,
        outlineColor: "#ffffff",
        borderWeight: 2,
      });
      map.add(polyline);
      overlays.push(polyline);
    }

    for (const station of mappedStations) {
      const marker = new amap.Marker({
        position: [station.point.lng, station.point.lat],
        title: `${station.seq}. ${station.name}`,
        content: `<div class="amap-station-marker">${station.seq}</div>`,
        zIndex: 80,
      });
      map.add(marker);
      overlays.push(marker);
    }

    if (overlays.length > 0) map.setFitView(overlays, false, [48, 48, 48, 48]);

    return () => {
      for (const overlay of overlays) {
        try {
          map.remove(overlay);
        } catch {
          /* 地图已销毁时忽略 */
        }
      }
    };
    // mappedStations / polylinePoints 由 line 派生，line 变化时重画即可
  }, [mapReady, line, amapRef, mapRef]);

  // 3) 车辆 Marker：方向配色 + 车牌标签；focusVehicleId 的车辆高亮
  useEffect(() => {
    const amap = amapRef.current;
    const map = mapRef.current;
    if (!mapReady || !amap || !map) return;
    if (!infoWindowRef.current) infoWindowRef.current = new amap.InfoWindow({ isCustom: false, autoMove: false });
    const infoWindow = infoWindowRef.current;

    const markers: AMapMarker[] = [];
    vehicleMarkerRef.current.clear();
    for (const vehicle of vehicles ?? []) {
      if (!isValidGeoPoint(vehicle.point)) continue;
      const position: LngLatTuple = [vehicle.point.lng, vehicle.point.lat];
      const focused = focusVehicleId === vehicle.id;
      const marker = new amap.Marker({
        position,
        zIndex: focused ? 160 : 120,
        title: `车辆 ${vehiclePlateLabel(vehicle)}`,
        content: vehicleMarkerHtml(vehicle, focused),
      });
      marker.on("click", () => {
        openVehicleIdRef.current = vehicle.id;
        infoWindow.setContent(vehicleInfoHtml(vehicle, line.name));
        infoWindow.open(map, position);
        // 同步选中右侧卡片：两侧高亮必须是同一辆车
        onFocusVehicle?.(vehicle);
      });
      map.add(marker);
      markers.push(marker);
      vehicleMarkerRef.current.set(vehicle.id, { marker, position, vehicle });
    }

    return () => {
      for (const marker of markers) {
        try {
          map.remove(marker);
        } catch {
          /* 地图已销毁时忽略 */
        }
      }
      vehicleMarkerRef.current.clear();
    };
  }, [mapReady, vehicles, line.name, focusVehicleId, onFocusVehicle]);

  // 4) 车辆卡片点击聚焦：地图居中、放大并弹 InfoWindow
  //    以 focusToken（每次点击自增）为触发条件：重复点同一辆车也会重新居中
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    if (focusVehicleId === null) {
      lastCenteredRef.current = null;
      openVehicleIdRef.current = null;
      infoWindowRef.current?.close();
      return;
    }
    if (lastCenteredRef.current === focusToken) return;
    const entry = vehicleMarkerRef.current.get(focusVehicleId);
    if (!entry) return;
    lastCenteredRef.current = focusToken;
    openVehicleIdRef.current = focusVehicleId;
    if (focusOrigin === "card") {
      // setZoom + setCenter 在 AMap 2.0 里连续调用可能被后一次覆盖，优先用 setZoomAndCenter
      if (typeof map.setZoomAndCenter === "function") {
        map.setZoomAndCenter(16, entry.position);
      } else {
        map.setZoom(16);
        map.setCenter(entry.position);
      }
    }
    const infoWindow = infoWindowRef.current;
    if (infoWindow) {
      infoWindow.setContent(vehicleInfoHtml(entry.vehicle, line.name));
      infoWindow.open(map, entry.position);
    }
  }, [mapReady, focusVehicleId, focusToken, focusOrigin, line.name]);

  // 5) 气泡跟随实时帧：卡片每 10s 换一帧，开着的气泡必须用同一帧重绘，
  //    否则就是「卡片说 A 站、气泡说 B 站」的自相矛盾（含车辆下线后残留的幽灵气泡）
  useEffect(() => {
    const map = mapRef.current;
    const infoWindow = infoWindowRef.current;
    const openedId = openVehicleIdRef.current;
    if (!mapReady || !map || !infoWindow || !openedId) return;
    if (typeof infoWindow.getIsOpen === "function" && !infoWindow.getIsOpen()) {
      openVehicleIdRef.current = null;
      return;
    }
    const entry = vehicleMarkerRef.current.get(openedId);
    if (!entry) {
      infoWindow.close();
      openVehicleIdRef.current = null;
      return;
    }
    infoWindow.setContent(vehicleInfoHtml(entry.vehicle, line.name));
    if (typeof infoWindow.setPosition === "function") infoWindow.setPosition(entry.position);
    else infoWindow.open(map, entry.position);
  }, [mapReady, vehicles, line.name]);

  return (
    <div className={`map-shell${status === "no-key" || status === "no-coords" ? " is-fallback" : ""}`}>
      <div ref={containerRef} className="map-canvas" role="img" aria-label="线路地图" />

      {status === "loading" ? (
        <div className="map-state" aria-live="polite">
          <span className="spinner" aria-hidden />
          <h3 className="map-state-title">地图加载中…</h3>
          <p className="map-state-desc">正在加载高德 JS API 与线路坐标</p>
        </div>
      ) : null}

      {status === "ready" ? (
        <div className="map-hint" aria-hidden>
          {"GCJ-02 坐标 · 点击车辆卡片可聚焦"}
          {skippedStations > 0 ? ` · ${skippedStations} 个站源站未给坐标，不在图上打点（站序会跳号）` : ""}
        </div>
      ) : null}

      {status === "error" ? (
        <div className="map-state" role="alert">
          <div className="map-state-icon" aria-hidden>
            🗺️
          </div>
          <h3 className="map-state-title">地图加载失败</h3>
          <p className="map-state-desc">{errorText || "高德 JS API 加载失败"}</p>
          <p className="map-state-desc">站点列表与实时数据不受影响，可继续查看。</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setReloadToken((value) => value + 1)}>
            重新加载地图
          </button>
        </div>
      ) : null}

      {status === "no-key" ? (
        <div className="map-state">
          <div className="map-state-icon" aria-hidden>
            🗺️
          </div>
          <h3 className="map-state-title">未配置高德地图 Key，已降级为列表</h3>
          {isDesktopApp() ? (
            <>
              <p className="map-state-desc">
                桌面版不内置任何 Key。填入你自己的高德「Web端(JS API)」Key 后地图即可显示；不填也能正常查线路、站点与实时车辆。
              </p>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => requestKeySettings()}>
                填写高德 Key
              </button>
            </>
          ) : (
            <>
              <p className="map-state-desc">
                在 <code>apps/web/.env.local</code> 中设置 <code>VITE_AMAP_KEY</code>（高德「Web端(JS API)」key）后重启开发服务即可显示地图。无 key 不影响站点列表、实时车辆与到站预测。
              </p>
              <p className="map-state-desc">
                申请地址：console.amap.com/dev/key/app（服务平台选「Web端(JS API)」）；2021 年之后的新 key 还需配套
                <code>VITE_AMAP_SECURITY_CODE</code>。
              </p>
            </>
          )}
        </div>
      ) : null}

      {status === "no-coords" ? (
        <div className="map-state">
          <div className="map-state-icon" aria-hidden>
            📍
          </div>
          <h3 className="map-state-title">该线路暂无可用坐标，仅站点列表</h3>
          <p className="map-state-desc">
            {company === "09"
              ? "09 的站点坐标由源站实时下发，这条线路的站点这次没带上坐标，地图无法打点；下方站点列表与到站预测照常可用。"
              : "这条线路的站点没有可用坐标（源站没给经纬度，或离线核对表里查不到这个站名），地图无法打点；下方站点列表与到站预测照常可用。"}
          </p>
        </div>
      ) : null}
    </div>
  );
}
