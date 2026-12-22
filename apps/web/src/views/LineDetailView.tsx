/** 线路详情：方向切换 + 地图（轨迹/站点/车辆）+ 10s 实时轮询 + 站点到站预测 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CompanyId, Direction, LineDetail, Vehicle } from "@hsbus/core/types";
import { getLine, getRealtime } from "../api.ts";
import { ApiError } from "../lib/api-error.ts";
import { usePolling } from "../hooks/usePolling.ts";
import { getCompanyMeta } from "../lib/companies.ts";
import { companyThemeStyle } from "../lib/style.ts";
import { directionArrow, directionLabel, errorMessage, formatClock, isAbortError, isValidGeoPoint } from "../lib/format.ts";
import { ErrorPanel, LoadingSkeleton } from "../components/StateViews.tsx";
import { MapPanel, type FocusOrigin } from "../components/MapPanel.tsx";
import { StationList } from "../components/StationList.tsx";
import { VehicleList } from "../components/VehicleList.tsx";
import { totalStationVehicleCount, readStationVehicleMark } from "../lib/station-extra.ts";
import { normalizeVehiclesToStations } from "../lib/vehicle.ts";

const REALTIME_INTERVAL_MS = 10_000;

/** 网关返回 UNSUPPORTED（该源无实时车辆）不是「刷新失败」，不弹错误条 */
function isUnsupportedError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "UNSUPPORTED";
}

interface LineDetailViewProps {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  onBack: () => void;
  /** 返回按钮文案（从实时看板 / 线路总览进入时不同） */
  backLabel?: string;
  onDirectionChange: (direction: Direction) => void;
}

export function LineDetailView({
  company,
  lineId,
  direction,
  onBack,
  backLabel = "返回线路总览",
  onDirectionChange,
}: LineDetailViewProps) {
  const [detail, setDetail] = useState<LineDetail | null>(null);
  const [detailError, setDetailError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  /**
   * 卡片与地图的共同选中状态。
   * 光有 id 不够：重复点同一辆车时 id 不变，React 直接 bail out，地图就不会再居中一次；
   * 所以每次点击都自增 token，并记下这次是从卡片点的还是从地图标记点的。
   */
  const [focus, setFocus] = useState<{ id: string | null; token: number; origin: FocusOrigin }>({
    id: null,
    token: 0,
    origin: "card",
  });

  const companyMeta = getCompanyMeta(company);
  const supportsVehicles = companyMeta?.supports.vehicles ?? true;

  // 线路详情（站点 + 轨迹）
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    setDetailError(null);
    getLine(company, lineId, direction, controller.signal)
      .then((data) => {
        if (!alive) return;
        setDetail(data);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setDetailError(error);
        setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [company, lineId, direction, reloadNonce]);

  // 方向/线路切换时清空旧车辆与聚焦状态，避免显示上一方向的车
  useEffect(() => {
    setVehicles([]);
    setFocus({ id: null, token: 0, origin: "card" });
  }, [company, lineId, direction]);

  const fetchRealtime = useCallback(
    async (signal: AbortSignal) => {
      const data = await getRealtime(company, lineId, direction, signal);
      setVehicles(Array.isArray(data.vehicles) ? data.vehicles : []);
    },
    [company, lineId, direction],
  );

  const polling = usePolling(fetchRealtime, {
    intervalMs: REALTIME_INTERVAL_MS,
    enabled: !loading && detailError === null && supportsVehicles,
    resetKey: `${company}:${lineId}:${direction}:${reloadNonce}`,
  });

  const handleRefresh = (): void => setReloadNonce((value) => value + 1);

  /** 卡片点击：选中并在地图上居中 */
  const handleCardFocus = useCallback((vehicle: Vehicle): void => {
    setFocus((prev) => ({ id: vehicle.id, origin: "card", token: prev.token + 1 }));
  }, []);
  /** 地图标记点击：只把右侧卡片选中（车已经在视野里，不必再拉近） */
  const handleMapFocus = useCallback((vehicle: Vehicle): void => {
    setFocus((prev) => ({ id: vehicle.id, origin: "map", token: prev.token + 1 }));
  }, []);

  // 以下派生数据必须在 early return 之前算（hook 不能有条件调用）；
  // 缓存的意义不只是省算力：MapPanel 的车辆 effect 以数组引用为依赖，
  // 每次 render 都新建数组会让地图在「x 秒后自动刷新」的每一跳里重画所有车辆。
  const stations = useMemo(() => (detail && Array.isArray(detail.stations) ? detail.stations : []), [detail]);

  /**
   * 05 没有车辆 GPS：按「站点 → N 辆车 / 车牌」合成车辆卡片，
   * 让休宁的「在线车辆」也能像 01 一样显示「车号 + 当前位置（站名）」。
   * 坐标固定 0,0 + extra.noCoord=true，不会在地图上被打点。
   */
  const stationDerivedVehicles = useMemo<Vehicle[]>(() => {
    if (company !== "05" || detail === null) return [];
    const fetchedAt = detail.fetchedAt;
    return stations.flatMap((station) => {
      const mark = readStationVehicleMark(station);
      if (!mark || mark.count <= 0) return [];
      const vehicle: Vehicle = {
        id: `05:${mark.plate ?? station.id}@${station.id}`,
        company: "05",
        point: { lng: 0, lat: 0 },
        direction: 0,
        stopIndex: station.seq,
        currentStationName: station.name,
        capturedAt: fetchedAt,
        extra: {
          noCoord: true,
          stationVehicleCount: mark.count,
          ...(mark.plate !== undefined ? { plate: mark.plate } : {}),
        },
      };
      if (mark.plate !== undefined) vehicle.plate = mark.plate;
      return [vehicle];
    });
  }, [company, stations, detail]);

  /**
   * 车辆展示用的唯一数据源：源站报的当前站与车辆坐标对不上时按最近站修正
   * （规则见 lib/vehicle.ts 的 normalizeVehiclesToStations）。
   * 修正结果同时喂给车辆卡片、地图打点/气泡和站点列表——三者必须用同一份，
   * 否则同一辆车会在卡片里说 A 站、在地图气泡里说 B 站。
   */
  const normalizedVehicles = useMemo(
    () => normalizeVehiclesToStations(vehicles, stations),
    [vehicles, stations],
  );
  const displayVehicles = useMemo(
    () => (vehicles.length > 0 ? normalizedVehicles : stationDerivedVehicles),
    [vehicles, normalizedVehicles, stationDerivedVehicles],
  );

  if (!detail) {
    return (
      <section className="view detail-view">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
          ← {backLabel}
        </button>
        {loading ? (
          <LoadingSkeleton rows={4} label="正在加载线路详情…" />
        ) : (
          <ErrorPanel
            title="线路详情加载失败"
            error={detailError}
            onRetry={handleRefresh}
            hint="可返回总览重新选择线路；若源站暂不可达，稍后再试。"
          />
        )}
      </section>
    );
  }

  const hasStationCoords = stations.some((station) => isValidGeoPoint(station.point));
  /** 05 休宁：车辆信息在站点 extra 里（无 GPS），「在线车辆」空态带上车数 */
  const stationVehicleTotal = totalStationVehicleCount(stations);
  const vehicleEmptyHint =
    company === "05"
      ? stationVehicleTotal > 0
        ? `休宁源不提供车辆 GPS 坐标，车辆信息已标注在下方站点列表（共 ${stationVehicleTotal} 辆车）`
        : "休宁源不提供车辆 GPS 坐标，车辆信息已标注在下方站点列表（当前无车辆标注）。"
      : company === "09"
        ? "黄山区为站点级到站状态（无车辆 GPS）：运营时段内显示各站「已到站/即将到站」，当前没有站有车到站（可能已收班）。"
        : supportsVehicles
          ? "当前没有在线车辆（可能已收班，或源站实时接口暂无数据）。"
          : "该源不提供实时车辆位置。";

  return (
    <section className="view detail-view" style={companyThemeStyle(company)}>
      <button type="button" className="btn btn-ghost btn-sm detail-back" onClick={onBack}>
        ← {backLabel}
      </button>

      <div className="detail-head">
        <div className="detail-title-row">
          <div className="detail-title-main">
            <h2 className="detail-line-name">
              {detail.name}
              {detail.alias ? <span className="line-alias">{detail.alias}</span> : null}
            </h2>
            <p className="detail-route">
              <span>{detail.startStation ?? "未知起点"}</span>
              <span className="route-arrow" aria-hidden>
                →
              </span>
              <span>{detail.endStation ?? "未知终点"}</span>
            </p>
            <p className="detail-meta-line">
              <span>首班 {detail.firstTime ?? "—"}</span>
              <span>末班 {detail.lastTime ?? "—"}</span>
              {detail.price ? <span>{detail.price}</span> : null}
              {detail.code ? <span>编码 {detail.code}</span> : null}
              <span className={`realtime-badge${detail.realtime ? " is-live" : ""}`}>
                {detail.realtime ? <span className="live-dot" aria-hidden /> : null}
                {detail.realtime ? "实时" : "无实时"}
              </span>
            </p>
          </div>
          <div className="direction-toggle" role="group" aria-label="切换行驶方向">
            {([0, 1] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                className={`dir-btn${direction === dir ? " is-active" : ""}`}
                aria-pressed={direction === dir}
                onClick={() => {
                  if (dir !== direction) onDirectionChange(dir);
                }}
              >
                {directionLabel(dir)}
              </button>
            ))}
          </div>
        </div>

        <div className="detail-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={handleRefresh} disabled={loading}>
            {loading ? "刷新中…" : "刷新"}
          </button>
          {supportsVehicles ? (
            <span className={`countdown${polling.paused ? " is-paused" : ""}`}>
              {polling.paused ? (
                "页面不可见，自动刷新已暂停"
              ) : (
                <>
                  <span className="countdown-num">{polling.secondsLeft}</span> 秒后自动刷新
                </>
              )}
            </span>
          ) : (
            <span className="countdown is-paused">该源无实时车辆，自动刷新已关闭</span>
          )}
          {polling.lastUpdated ? <span className="muted tiny">实时更新于 {formatClock(polling.lastUpdated)}</span> : null}
        </div>
      </div>

      {polling.error !== null && !isAbortError(polling.error) && !isUnsupportedError(polling.error) ? (
        <div className="alert alert--warning" role="status">
          <strong>实时数据刷新失败：</strong>
          {errorMessage(polling.error)}
          {polling.lastUpdated ? `（仍显示 ${formatClock(polling.lastUpdated)} 的数据）` : "（暂无实时车辆数据）"}
        </div>
      ) : null}

      {!supportsVehicles ? (
        <div className="alert alert--info">
          {company === "05"
            ? "休宁源不提供车辆 GPS 坐标；车辆信息为站点级（车号 + 所在站），下方「在线车辆」与站点列表已按站点统计显示。"
            : "该源不提供实时车辆位置，仅展示站点与到站预测。"}
        </div>
      ) : null}

      {!hasStationCoords ? (
        <div className="alert alert--info">
          {company === "09"
            ? "09 的站点坐标由源站实时下发，这条线路的站点这次没带上坐标，已跳过地图打点，仅展示站点列表。"
            : "这条线路的站点没有可用坐标（源站没给，或离线补齐表里查不到这个站名），已跳过地图打点，仅展示站点列表。"}
        </div>
      ) : null}

      {detailError !== null && detail !== null ? (
        <div className="alert alert--warning" role="status">
          <strong>线路详情刷新失败：</strong>
          {errorMessage(detailError)}（当前显示上一次成功的数据）
        </div>
      ) : null}

      <div className="detail-layout">
        <section className="detail-map-panel">
          <MapPanel
            company={company}
            line={detail}
            vehicles={displayVehicles}
            focusVehicleId={focus.id}
            focusToken={focus.token}
            focusOrigin={focus.origin}
            onFocusVehicle={handleMapFocus}
          />
          <div className="map-legend">
            <span className="legend-item">
              <span className="legend-swatch is-line" aria-hidden />
              线路轨迹
            </span>
            <span className="legend-item">
              <span className="legend-swatch is-station" aria-hidden />
              站点
            </span>
            <span className="legend-item">
              <span className="legend-swatch is-vehicle-up" aria-hidden />
              车辆 {directionArrow(0)} {directionLabel(0)}
            </span>
            <span className="legend-item">
              <span className="legend-swatch is-vehicle-down" aria-hidden />
              车辆 {directionArrow(1)} {directionLabel(1)}
            </span>
          </div>
        </section>

        <aside className="detail-side">
          <VehicleList
            vehicles={displayVehicles}
            emptyHint={vehicleEmptyHint}
            focusVehicleId={focus.id}
            onFocusVehicle={handleCardFocus}
            showCount={company !== "05" || displayVehicles.length > 0}
          />
          <section className="station-panel">
            <div className="station-panel-head">
              <h3>
                站点 <span className="count-pill">{stations.length}</span>
              </h3>
              <span className="muted tiny">点击站点查看到站预测</span>
            </div>
            <StationList
              company={company}
              stations={stations}
              vehicles={displayVehicles}
              fetchedAt={detail.fetchedAt}
              onRefresh={handleRefresh}
            />
          </section>
        </aside>
      </div>
    </section>
  );
}
