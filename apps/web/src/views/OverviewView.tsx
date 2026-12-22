/** 线路总览：公司 Tab + 线路列表（本地过滤）+ 源站不可用分组说明 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CompanyId, CompanyMeta, Direction, LineSummary } from "@hsbus/core/types";
import { loadCompanyLines } from "../lib/lines-cache.ts";
import { getLive } from "../api.ts";
import { restoreScroll } from "../lib/scroll-memory.ts";
import { COMPANIES, LIVE_COMPANY_TABS } from "../lib/companies.ts";
import { companyThemeStyle } from "../lib/style.ts";
import { formatClock } from "../lib/format.ts";
import { parseVehicleLineRef } from "../lib/vehicle.ts";
import { CompanyTabs } from "../components/CompanyTabs.tsx";
import { LineCard } from "../components/LineCard.tsx";
import { EmptyState, ErrorPanel, LoadingSkeleton } from "../components/StateViews.tsx";

interface OverviewViewProps {
  onOpenLine: (company: CompanyId, lineId: string, direction: Direction) => void;
  onSearchStation: (keyword: string) => void;
}

type LinesState =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; lines: LineSummary[]; fetchedAt: number; cached: boolean };

export function OverviewView({ onOpenLine, onSearchStation }: OverviewViewProps) {
  const [selected, setSelected] = useState<CompanyId>(() => {
    // 从详情返回时保持离开前的公司 Tab（否则会跳回 01，看起来像“退回主页”）
    const saved = sessionStorage.getItem("hsbus:overview:company");
    return LIVE_COMPANY_TABS.some((meta) => meta.id === saved) ? (saved as CompanyId) : "01";
  });
  useEffect(() => {
    sessionStorage.setItem("hsbus:overview:company", selected);
  }, [selected]);
  const [unavailableOpen, setUnavailableOpen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const restoredOnceRef = useRef(false);
  const [linesState, setLinesState] = useState<LinesState>({ status: "loading" });
  const [reloadNonce, setReloadNonce] = useState(0);
  const forceNextRef = useRef(false);
  /** 线路 → 在途车辆数（键：nativeId:direction；来自 /api/live?full=1） */
  const [liveCounts, setLiveCounts] = useState<{
    status: "loading" | "ready" | "unavailable";
    counts: Record<string, number>;
  }>({ status: "loading", counts: {} });

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const force = forceNextRef.current;
    forceNextRef.current = false;
    setLinesState({ status: "loading" });
    loadCompanyLines(selected, { signal: controller.signal, force })
      .then((snapshot) => {
        if (!alive) return;
        setLinesState({
          status: "ready",
          lines: Array.isArray(snapshot.item.lines) ? snapshot.item.lines : [],
          fetchedAt: snapshot.fetchedAt,
          cached: snapshot.cached,
        });
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setLinesState({ status: "error", error });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [selected, reloadNonce]);

  // 每条线路的当前在途车辆数：/api/live?full=1 扫全部线路（网关 full 缓存 60s）
  useEffect(() => {
    if (linesState.status !== "ready") return;
    let alive = true;
    const controller = new AbortController();
    setLiveCounts({ status: "loading", counts: {} });
    getLive({ company: selected, full: true, signal: controller.signal })
      .then((data) => {
        if (!alive) return;
        const item = data.items.find((entry) => entry.company === selected);
        const counts: Record<string, number> = {};
        for (const vehicle of item?.vehicles ?? []) {
          const ref = parseVehicleLineRef(vehicle);
          if (!ref) continue;
          const key = `${ref.nativeId}:${ref.direction}`;
          counts[key] = (counts[key] ?? 0) + 1;
        }
        setLiveCounts({ status: "ready", counts });
      })
      .catch(() => {
        if (alive) setLiveCounts({ status: "unavailable", counts: {} });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [selected, linesState.status, reloadNonce]);

  const countTextFor = (line: LineSummary): string => {
    if (liveCounts.status === "unavailable") return "查不到";
    if (liveCounts.status === "loading") return "查询中…";
    const key = `${line.nativeId}:${line.direction}`;
    return `在途 ${liveCounts.counts[key] ?? 0} 辆`;
  };

  const selectedMeta = LIVE_COMPANY_TABS.find((meta) => meta.id === selected);

  // 返回列表页时恢复滚动位置：只在首次挂载恢复一次，切公司不再触发（否则会跳到中下部）
  useEffect(() => {
    if (linesState.status === "ready" && !restoredOnceRef.current) {
      restoredOnceRef.current = true;
      restoreScroll("#/");
    }
  }, [linesState.status]);

  const filteredLines = useMemo(() => {
    if (linesState.status !== "ready") return [];
    const keyword = query.trim().toLowerCase();
    const matched = linesState.lines.filter((line) => {
      if (!keyword) return true;
      return (
        line.name.toLowerCase().includes(keyword) ||
        (line.alias ?? "").toLowerCase().includes(keyword) ||
        (line.code ?? "").toLowerCase().includes(keyword)
      );
    });
    return [...matched].sort(
      (left, right) =>
        left.name.localeCompare(right.name, "zh-CN", { numeric: true }) || left.direction - right.direction,
    );
  }, [linesState, query]);

  const handleReload = (): void => {
    forceNextRef.current = true;
    setReloadNonce((value) => value + 1);
  };

  const handleSelectCompany = (meta: CompanyMeta): void => {
    if (meta.id === selected) return;
    setSelected(meta.id);
    setUnavailableOpen(null);
    // 切换公司回到页面顶部（不沿用上一个公司的滚动位置）
    window.scrollTo({ top: 0, behavior: "auto" });
  };

  const handleToggleUnavailable = (meta: CompanyMeta): void => {
    setUnavailableOpen((previous) => (previous === meta.id ? null : meta.id));
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    onSearchStation(query.trim());
  };

  return (
    <section className="view overview-view">
      <div className="view-head">
        <h2 className="view-title">线路总览</h2>
        <p className="view-desc">
          黄山市 {COMPANIES.length} 家公交公司 · {LIVE_COMPANY_TABS.length} 家可实时查询（{LIVE_COMPANY_TABS.map((meta) => meta.short).join(" / ")}）。选择公司看线路，点击线路进入实时详情。
        </p>
      </div>

      <form className="search-bar" role="search" onSubmit={handleSubmit}>
        <label className="search-input-wrap">
          <span className="search-icon" aria-hidden>
            🔍
          </span>
          <input
            className="search-input"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="输入线路名过滤，如 1路 / 6001"
            aria-label="按线路名过滤；输入站名后点「搜站点」可跨公司查到站预测"
          />
        </label>
        <button type="submit" className="btn btn-primary search-submit">
          搜站点
        </button>
      </form>
      <p className="search-hint">输入线路名即时过滤当前公司线路；输入站名（如「火车站」）后点「搜站点」可跨公司查到站预测。</p>

      <CompanyTabs
        selected={selected}
        unavailableOpen={unavailableOpen}
        onSelect={handleSelectCompany}
        onToggleUnavailable={handleToggleUnavailable}
      />

      {selectedMeta ? (
        <div className="lines-toolbar">
          <div className="lines-toolbar-left">
            <span className="company-badge" style={companyThemeStyle(selectedMeta.id)}>
              {selectedMeta.short}
            </span>
            <span className="toolbar-coverage">{selectedMeta.coverage ?? "覆盖范围未知"}</span>
          </div>
          <div className="lines-toolbar-right">
            {linesState.status === "ready" ? (
              <span className="muted tiny">
                {linesState.cached ? "前端缓存 · 5 分钟内" : `获取于 ${formatClock(linesState.fetchedAt)}`}
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleReload}
              disabled={linesState.status === "loading"}
            >
              刷新
            </button>
          </div>
        </div>
      ) : null}

      <div id="company-lines">
        {linesState.status === "loading" ? (
          <LoadingSkeleton rows={4} label={`正在加载${selectedMeta?.short ?? ""}线路…`} />
        ) : null}

        {linesState.status === "error" ? (
          <ErrorPanel
            title="线路列表加载失败"
            error={linesState.error}
            onRetry={handleReload}
            hint="可能是 API 网关未启动或该源暂时不可达；重试或切换到其它公司。"
          />
        ) : null}

        {linesState.status === "ready" ? (
          filteredLines.length === 0 ? (
            <EmptyState
              icon="🔎"
              title={query.trim() ? `没有匹配「${query.trim()}」的线路` : "该源暂无线路数据"}
              description={
                query.trim()
                  ? "可清空输入框查看全部线路，或改用「搜站点」按站名查询。"
                  : "稍后重试，或切换到其它公司。"
              }
              action={
                query.trim() ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setQuery("")}>
                    清空过滤
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              <p className="lines-count">
                共 {linesState.lines.length} 条方向记录 · 当前显示 {filteredLines.length} 条
              </p>
              <ul className="line-list">
                {filteredLines.map((line) => (
                  <li key={line.id}>
                    <LineCard
                      line={line}
                      countText={countTextFor(line)}
                      onOpen={(item) => onOpenLine(item.company, item.nativeId, item.direction)}
                    />
                  </li>
                ))}
              </ul>
            </>
          )
        ) : null}
      </div>
    </section>
  );
}
