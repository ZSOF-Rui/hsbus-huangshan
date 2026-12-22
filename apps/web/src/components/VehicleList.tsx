/**
 * 在线车辆列表（车辆卡片）。
 *
 * 两/三行结构：
 *   车牌号（大、粗）                    ▲ 方向
 *   当前位置：市政府西门 · 上一站：东方家园东门
 *   速度 26 km/h · 更新于 12 秒前
 *
 * - 有合法坐标的车辆可点击 → 通知地图居中并高亮（05 无坐标不可点）
 * - 05 休宁没有车辆 GPS，空态文案由父组件传入（说明车辆信息在站点列表里）
 */
import type { Vehicle } from "@hsbus/core/types";
import { directionArrow, directionClass, directionLabel } from "../lib/format.ts";
import { vehicleCardInfo } from "../lib/vehicle.ts";

interface VehicleListProps {
  vehicles: Vehicle[];
  emptyHint?: string;
  /** 当前在地图上高亮的车辆 id */
  focusVehicleId?: string | null;
  /** 点击车辆卡片（仅 hasCoords 的车辆会触发） */
  onFocusVehicle?: (vehicle: Vehicle) => void;
  /** 是否显示右上角「在线车辆 N」数量（05 无 GPS 时隐藏，避免与站点标注车数混淆） */
  showCount?: boolean;
}

export function VehicleList({
  vehicles,
  emptyHint = "当前没有在线车辆（可能已收班，或源站实时接口暂无数据）。",
  focusVehicleId = null,
  onFocusVehicle,
  showCount = true,
}: VehicleListProps) {
  return (
    <section className="vehicle-panel" aria-label="在线车辆">
      <div className="vehicle-panel-head">
        <h3>在线车辆</h3>
        {showCount ? <span className="count-pill">{vehicles.length}</span> : null}
      </div>

      {vehicles.length === 0 ? (
        <p className="muted">{emptyHint}</p>
      ) : (
        <ul className="vehicle-list">
          {vehicles.map((vehicle) => {
            const info = vehicleCardInfo(vehicle);
            const canFocus = info.hasCoords && typeof onFocusVehicle === "function";
            const focused = focusVehicleId === vehicle.id;
            // 05 休宁：车辆是「站点级」合成卡片（无坐标/无方向），不画方向箭头
            const stationLevel = vehicle.extra?.noCoord === true || vehicle.extra?.stationLevel === true;
            const className = `vehicle-item${canFocus ? " is-clickable" : ""}${focused ? " is-focused" : ""}`;
            const body = (
              <>
                <span className="vehicle-row">
                  <span className="vehicle-plate">{info.plate}</span>
                  {stationLevel ? null : (
                    <span
                      className={`vehicle-arrow ${directionClass(info.direction)}`}
                      role="img"
                      aria-label={directionLabel(info.direction)}
                    >
                      {directionArrow(info.direction)}
                    </span>
                  )}
                </span>
                <span className="vehicle-location">{info.location}</span>
                {info.speed || info.updated ? (
                  <span className="vehicle-meta">
                    {info.speed ? <span>速度 {info.speed}</span> : null}
                    {info.updated ? <span>更新于 {info.updated}</span> : null}
                  </span>
                ) : null}
                {stationLevel ? <span className="vehicle-focus-hint">站点级到站状态（无车辆 GPS）</span> : null}
                {canFocus ? <span className="vehicle-focus-hint">点击在地图上聚焦</span> : null}
              </>
            );

            return (
              <li className="vehicle-item-wrap" key={vehicle.id}>
                {canFocus ? (
                  <button
                    type="button"
                    className={className}
                    aria-pressed={focused}
                    aria-label={`在地图上聚焦车辆 ${info.plate}`}
                    onClick={() => onFocusVehicle?.(vehicle)}
                  >
                    {body}
                  </button>
                ) : (
                  <div className={className}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
