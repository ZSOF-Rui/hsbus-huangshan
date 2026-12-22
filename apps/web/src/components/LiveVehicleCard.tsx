/**
 * 实时看板车辆卡片：车牌/车号、线路名、当前位置、方向、更新时间。
 * 能解析出线路引用时可点击进入线路详情；解析失败则退化为不可点击卡片。
 */
import type { CompanyId, Direction, Vehicle } from "@hsbus/core/types";
import { directionLabel } from "../lib/format.ts";
import { parseVehicleLineRef, vehicleCardInfo } from "../lib/vehicle.ts";

interface LiveVehicleCardProps {
  vehicle: Vehicle;
  onOpenLine: (company: CompanyId, lineId: string, direction: Direction) => void;
}

export function LiveVehicleCard({ vehicle, onOpenLine }: LiveVehicleCardProps) {
  const info = vehicleCardInfo(vehicle);
  const lineRef = parseVehicleLineRef(vehicle);
  const lineName = vehicle.lineName?.trim() || "未知线路";

  const body = (
    <>
      <span className="live-card-row">
        <span className="live-card-plate">{info.plate}</span>
        <span className="live-card-direction">{directionLabel(vehicle.direction)}</span>
      </span>
      <span className="live-card-line">{lineName}</span>
      <span className="live-card-location">{info.location}</span>
      <span className="live-card-meta">
        {info.speed ? <span>速度 {info.speed}</span> : null}
        {info.updated ? <span>更新于 {info.updated}</span> : null}
        {lineRef ? <span className="live-card-go">进入线路 ›</span> : null}
      </span>
    </>
  );

  if (!lineRef) {
    return <div className="live-card">{body}</div>;
  }

  return (
    <button
      type="button"
      className="live-card is-clickable"
      aria-label={`查看 ${lineName} ${info.plate}`}
      onClick={() => onOpenLine(vehicle.company, lineRef.nativeId, lineRef.direction)}
    >
      {body}
    </button>
  );
}
