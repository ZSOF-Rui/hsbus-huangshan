/** 线路卡片：线路名 / 方向 / 起终点 / 首末班 / 实时徽标，整卡可点进详情 */
import type { LineSummary } from "@hsbus/core/types";
import { directionClass, directionLabel } from "../lib/format.ts";
import { companyThemeStyle } from "../lib/style.ts";

interface LineCardProps {
  line: LineSummary;
  onOpen: (line: LineSummary) => void;
  /** 当前在途车辆文案：`在途 3 辆` / `查不到` / `查询中…` */
  countText?: string;
}

export function LineCard({ line, onOpen, countText }: LineCardProps) {
  return (
    <article className="line-card" style={companyThemeStyle(line.company)}>
      <button
        type="button"
        className="line-card-button"
        onClick={() => onOpen(line)}
        aria-label={`查看 ${line.name} ${directionLabel(line.direction)} 线路详情`}
      >
        <span className="line-card-main">
          <span className="line-card-title-row">
            <span className="line-name">{line.name}</span>
            {line.alias ? <span className="line-alias">{line.alias}</span> : null}
            <span className={`direction-pill ${directionClass(line.direction)}`}>{directionLabel(line.direction)}</span>
          </span>
          <span className="line-route">
            <span className="route-station">{line.startStation ?? "未知起点"}</span>
            <span className="route-arrow" aria-hidden>
              →
            </span>
            <span className="route-station">{line.endStation ?? "未知终点"}</span>
          </span>
          <span className="line-meta">
            <span className="line-meta-item">首班 {line.firstTime ?? "—"}</span>
            <span className="line-meta-item">末班 {line.lastTime ?? "—"}</span>
            {line.price ? <span className="line-meta-item">{line.price}</span> : null}
            {line.code ? <span className="line-meta-item">编码 {line.code}</span> : null}
          </span>
        </span>
        <span className="line-card-side">
          {countText ? <span className="line-count">{countText}</span> : null}
          <span className={`realtime-badge${line.realtime ? " is-live" : ""}`}>
            {line.realtime ? <span className="live-dot" aria-hidden /> : null}
            {line.realtime ? "实时" : "无实时"}
          </span>
          <span className="line-card-enter" aria-hidden>
            ›
          </span>
        </span>
      </button>
    </article>
  );
}
