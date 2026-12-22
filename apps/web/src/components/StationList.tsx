/**
 * 站点列表：序号 + 站名 + 实时状态 badge。
 *
 * badge 规则（对所有源统一按车辆字段判断，源站没给该字段就不渲染 badge）：
 * - 车辆在此：`currentStationId === station.nativeId`（01/07）或 `stopIndex === station.seq`（02/04/08）
 * - 刚驶离：`previousStationName === station.name`
 * - 最近车辆 N 站前：站序差 1～8
 * - 05：源站只给「某站几辆车 + 车牌」→ `1 辆车 · 车号 D09869D`
 * - 没有数据就不渲染 badge，不出现无意义的占位横线
 *
 * 展开面板：
 * - 05 用 station.extra 本地渲染（不请求 /api/station，避免无意义请求/失败覆盖）
 * - 其他源按需请求 /api/station，展示到站预测/在车列表，失败可重试
 */
import { useCallback, useState } from "react";
import type { CompanyId, Arrival, StationInfo, Vehicle } from "@hsbus/core/types";
import { getStation } from "../api.ts";
import { directionLabel, errorMessage, formatClock, formatEta } from "../lib/format.ts";
import { readStationVehicleMark, stationVehicleSummary } from "../lib/station-extra.ts";
import { plateLabel, vehiclePlateLabel } from "../lib/vehicle.ts";

interface StationListProps {
  company: CompanyId;
  stations: StationInfo[];
  vehicles: Vehicle[];
  /** 线路详情抓取时间（05 本地车辆标注的「更新时间」） */
  fetchedAt?: string;
  /** 刷新线路详情（05 本地标注没有请求可重试，用整体刷新） */
  onRefresh?: () => void;
}

interface ArrivalState {
  status: "loading" | "ready" | "error";
  arrivals: Arrival[];
  vehicles: Vehicle[];
  fetchedAt: string | null;
  error: unknown;
}

const ARRIVAL_CACHE_MS = 30_000;

export function StationList({ company, stations, vehicles, fetchedAt, onRefresh }: StationListProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [arrivalMap, setArrivalMap] = useState<Record<string, ArrivalState | undefined>>({});

  const loadArrivals = useCallback(
    async (station: StationInfo) => {
      setArrivalMap((prev) => ({
        ...prev,
        [station.id]: { status: "loading", arrivals: [], vehicles: [], fetchedAt: null, error: null },
      }));
      try {
        const data = await getStation({ company, stationId: station.nativeId });
        setArrivalMap((prev) => ({
          ...prev,
          [station.id]: {
            status: "ready",
            arrivals: Array.isArray(data.arrivals) ? data.arrivals : [],
            vehicles: Array.isArray(data.vehicles) ? data.vehicles : [],
            fetchedAt: typeof data.fetchedAt === "string" ? data.fetchedAt : null,
            error: null,
          },
        }));
      } catch (error: unknown) {
        setArrivalMap((prev) => ({
          ...prev,
          [station.id]: { status: "error", arrivals: [], vehicles: [], fetchedAt: null, error },
        }));
      }
    },
    [company],
  );

  const toggle = (station: StationInfo): void => {
    if (expandedId === station.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(station.id);
    // 05 的车辆信息在 station.extra 里，本地渲染即可，不发请求
    if (company === "05") return;
    const cached = arrivalMap[station.id];
    const cacheFresh =
      cached?.status === "ready" &&
      cached.fetchedAt !== null &&
      Date.now() - new Date(cached.fetchedAt).getTime() < ARRIVAL_CACHE_MS;
    if (!cacheFresh) void loadArrivals(station);
  };

  const indexedVehicles = vehicles.filter((vehicle) => typeof vehicle.stopIndex === "number");

  if (stations.length === 0) {
    return <p className="muted">该线路暂无站点数据。</p>;
  }

  return (
    <ul className="station-list">
      {stations.map((station) => {
        const open = expandedId === station.id;
        const state = arrivalMap[station.id];
        const mark = readStationVehicleMark(station);

        const atHere = vehicles.some(
          (vehicle) =>
            (vehicle.currentStationId !== undefined && vehicle.currentStationId === station.nativeId) ||
            (typeof vehicle.stopIndex === "number" && vehicle.stopIndex === station.seq),
        );
        const justLeft =
          station.name !== "" && vehicles.some((vehicle) => vehicle.previousStationName === station.name);
        const gaps = indexedVehicles
          .map((vehicle) => station.seq - (vehicle.stopIndex ?? 0))
          .filter((gap) => gap > 0 && gap <= 8);
        const nearestGap = atHere || gaps.length === 0 ? null : Math.min(...gaps);
        const showMarkBadge = mark !== null && mark.count > 0;

        return (
          <li className={`station-item${open ? " is-open" : ""}`} key={station.id}>
            <button type="button" className="station-row" aria-expanded={open} onClick={() => toggle(station)}>
              <span className="station-seq">{station.seq}</span>
              <span className="station-name">{station.name}</span>
              <span className="station-badges">
                {atHere ? <span className="station-badge is-bus">车辆在此</span> : null}
                {justLeft && !atHere ? <span className="station-badge is-left">刚驶离</span> : null}
                {nearestGap !== null ? <span className="station-badge">最近车辆 {nearestGap} 站前</span> : null}
                {showMarkBadge && mark ? (
                  <span className="station-badge is-bus">{stationVehicleSummary(mark)}</span>
                ) : null}
              </span>
              <span className="station-chevron" aria-hidden>
                {open ? "▴" : "▾"}
              </span>
            </button>

            {open ? (
              <div className="station-arrivals">
                {company === "05" ? (
                  <>
                    <div className="arrival-head">
                      <span>本站车辆（休宁源不提供 GPS 坐标）</span>
                      <span className="muted">
                        {fetchedAt ? `线路数据于 ${formatClock(fetchedAt)}` : "可刷新线路数据获取最新标注"}
                      </span>
                    </div>
                    {mark ? (
                      <>
                        <div className="station-local-row">
                          <span className="station-local-count">
                            {mark.count > 0 ? `${mark.count} 辆车` : (mark.cell2Text ?? "车辆标注")}
                          </span>
                          {mark.plate ? <span className="station-local-plate">{plateLabel(mark.plate)}</span> : null}
                        </div>
                        {mark.cell2Text || mark.cell4Text ? (
                          <p className="muted tiny">
                            源站原文：{[mark.cell2Text, mark.cell4Text].filter(Boolean).join(" / ")}
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <p className="muted">本站暂无车辆标注（可能无车，或源站当日尚未更新）。</p>
                    )}
                    {onRefresh ? (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={onRefresh}>
                        刷新线路数据
                      </button>
                    ) : null}
                  </>
                ) : (
                  <>
                    {!state || state.status === "loading" ? <p className="muted">正在查询本站到站预测…</p> : null}
                    {state?.status === "error" ? (
                      <div className="arrival-error">
                        <span>{errorMessage(state.error)}</span>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadArrivals(station)}>
                          重试
                        </button>
                      </div>
                    ) : null}
                    {state?.status === "ready" ? (
                      <>
                        <div className="arrival-head">
                          <span>本站到站预测</span>
                          <span className="arrival-head-right">
                            <span className="muted">更新于 {formatClock(state.fetchedAt)}</span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => void loadArrivals(station)}
                            >
                              重试
                            </button>
                          </span>
                        </div>
                        {state.arrivals.length === 0 && state.vehicles.length === 0 ? (
                          <p className="muted">暂无到站预测或在车数据（可能已收班，或该源不提供本站预测）。</p>
                        ) : null}
                        {state.arrivals.length > 0 ? (
                          <ul className="arrival-list">
                            {state.arrivals.map((arrival, index) => (
                              <li className="arrival-item" key={`${arrival.lineId ?? arrival.lineName ?? "line"}:${index}`}>
                                <span className="arrival-line">
                                  {arrival.lineName ?? "未知线路"}
                                  {arrival.direction !== undefined ? ` · ${directionLabel(arrival.direction)}` : ""}
                                </span>
                                <span className="arrival-eta">{formatEta(arrival)}</span>
                                {arrival.plate || arrival.vehicleId ? (
                                  <span className="arrival-plate">{plateLabel(arrival.plate, arrival.vehicleId)}</span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {state.vehicles.length > 0 ? (
                          <ul className="arrival-vehicles">
                            {state.vehicles.map((vehicle) => (
                              <li className="arrival-vehicle" key={vehicle.id}>
                                {vehiclePlateLabel(vehicle)}
                                {typeof vehicle.stopIndex === "number" ? ` · 第 ${vehicle.stopIndex} 站` : ""}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
