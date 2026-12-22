/**
 * 公司切换区：
 * - live 源横排 Tab（顺序来自 @hsbus/core 的 COMPANY_ORDER，当前 7 家）
 * - 03/06 归入「源站不可用」分组（源站平台侧不可达，不是聚合站漏数据，也不代表这些公司已停运）
 * - 悬停显示 title、点开展开原因面板，回答「为什么没有这家数据」
 */
import type { CompanyMeta } from "@hsbus/core/types";
import { CLOSED_COMPANIES, LIVE_COMPANY_TABS, familyLabel, statusLabel } from "../lib/companies.ts";
import { companyThemeStyle } from "../lib/style.ts";

interface CompanyTabsProps {
  selected: string;
  unavailableOpen: string | null;
  onSelect: (meta: CompanyMeta) => void;
  onToggleUnavailable: (meta: CompanyMeta) => void;
}

export function CompanyTabs({ selected, unavailableOpen, onSelect, onToggleUnavailable }: CompanyTabsProps) {
  const openMeta = CLOSED_COMPANIES.find((meta) => meta.id === unavailableOpen) ?? null;

  return (
    <div className="company-section">
      <div className="company-tabs" role="tablist" aria-label="选择公交公司">
        {LIVE_COMPANY_TABS.map((meta) => (
          <button
            key={meta.id}
            type="button"
            role="tab"
            aria-selected={selected === meta.id}
            aria-controls="company-lines"
            className={`company-tab${selected === meta.id ? " is-active" : ""}`}
            style={companyThemeStyle(meta.id)}
            onClick={() => onSelect(meta)}
          >
            <span className="company-dot" aria-hidden />
            <span className="company-tab-name">{meta.short}</span>
            <span className="company-tab-id">{meta.id}</span>
          </button>
        ))}
        <span className="company-tabs-hint" aria-hidden>
          {LIVE_COMPANY_TABS.length} 家可用
        </span>
      </div>

      <div className="unavailable-group">
        <span className="unavailable-label" title="源站平台侧不可达，不是聚合站漏数据，也不代表这些公司已停运">
          源站不可用 · 暂无法查询
        </span>
        {CLOSED_COMPANIES.map((meta) => (
          <button
            key={meta.id}
            type="button"
            className={`unavailable-chip${unavailableOpen === meta.id ? " is-open" : ""}`}
            title={meta.reason ?? "该源不可用"}
            aria-expanded={unavailableOpen === meta.id}
            onClick={() => onToggleUnavailable(meta)}
          >
            {meta.short}
            <span className="unavailable-id">{meta.id}</span>
          </button>
        ))}
      </div>

      {openMeta ? (
        <div className="unavailable-panel" role="note">
          <div className="unavailable-panel-head">
            <h3 className="unavailable-title">
              {openMeta.name} · {statusLabel(openMeta)}
            </h3>
            <span className="company-id-badge">{openMeta.id}</span>
          </div>
          <p className="unavailable-reason">
            <strong>原因：</strong>
            {openMeta.reason ?? "该源不可用"}
          </p>
          <dl className="meta-kv">
            <div>
              <dt>平台家族</dt>
              <dd>{familyLabel(openMeta.family)}</dd>
            </div>
            <div>
              <dt>源站入口</dt>
              <dd className="mono break-all">{openMeta.entry}</dd>
            </div>
            {openMeta.coverage ? (
              <div>
                <dt>覆盖范围</dt>
                <dd>{openMeta.coverage}</dd>
              </div>
            ) : null}
          </dl>
          {openMeta.notes && openMeta.notes.length > 0 ? (
            <ul className="unavailable-notes">
              {openMeta.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
          <p className="unavailable-foot">
            这不是聚合站漏了这家公司，而是源站平台把请求 302 到内网 IP / 域名失效，公网无法取数。源站恢复后，网关可按同一接口契约接入。
          </p>
        </div>
      ) : null}
    </div>
  );
}
