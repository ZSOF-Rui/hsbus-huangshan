/**
 * 实时车辆（`#/live`）：按公司展示当前在线车辆。
 *
 * - 网关 /api/live 支持分页（offset/limit，每页 12 条物理线路），这里首屏加载 1 页，
 *   滚动到底部（IntersectionObserver）再异步加载下一页，直到该公司所有线路都扫完；
 * - 15 秒自动刷新当前已加载的所有页（保持累计车辆数），手动刷新带 refresh=1；
 * - 切公司重置分页；点车辆卡片进入线路详情。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CompanyId, CompanyMeta, Direction } from "@hsbus/core/types";
import type { LiveCompanyItem } from "@hsbus/core/api";
import { getLive } from "../api.ts";
import { LiveVehicleCard } from "../components/LiveVehicleCard.tsx";
import { EmptyState, ErrorPanel, LoadingSkeleton } from "../components/StateViews.tsx";
import { usePolling } from "../hooks/usePolling.ts";
import { LIVE_COMPANY_TABS } from "../lib/companies.ts";
import { errorMessage, formatClock, isAbortError } from "../lib/format.ts";
import { restoreScroll } from "../lib/scroll-memory.ts";
import { companyThemeStyle } from "../lib/style.ts";

const REFRESH_MS = 15_000;
const PAGE_SIZE = 12;
const DEFAULT_COMPANY: CompanyId = "01";

interface LiveBoardViewProps {
  onOpenLine: (company: CompanyId, lineId: string, direction: Direction) => void;
}

type BoardState =
  | { status: "loading" }
  | { status: "ready"; item: LiveCompanyItem; updatedAt: string; pages: number };

function mergeItems(pages: LiveCompanyItem[]): LiveCompanyItem {
  const first = pages[0]!;
  const seen = new Set<string>();
  const vehicles: LiveCompanyItem["vehicles"] = [];
  let linesScanned = 0;
  for (const page of pages) {
    linesScanned += page.linesScanned;
    for (const vehicle of page.vehicles) {
      const key = `${vehicle.lineId ?? ""}:${vehicle.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      vehicles.push(vehicle);
    }
  }
  const cappedLines = Math.min(linesScanned, first.linesTotal);
  return {
    ...first,
    vehicles,
    linesScanned: cappedLines,
    partial: cappedLines < first.linesTotal,
  };
}

function appendPage(current: LiveCompanyItem, page: LiveCompanyItem): LiveCompanyItem {
  const seen = new Set(current.vehicles.map((vehicle) => `${vehicle.lineId ?? ""}:${vehicle.id}`));
  const vehicles = [
    ...current.vehicles,
    ...page.vehicles.filter((vehicle) => !seen.has(`${vehicle.lineId ?? ""}:${vehicle.id}`)),
  ];
  const linesScanned = Math.min(current.linesScanned + page.linesScanned, page.linesTotal);
  return { ...current, vehicles, linesScanned, partial: linesScanned < page.linesTotal };
}

export function LiveBoardView({ onOpenLine }: LiveBoardViewProps) {
  const [company, setCompany] = useState<CompanyId>(() => {
    const saved = sessionStorage.getItem("hsbus:live:company");
    return LIVE_COMPANY_TABS.some((meta) => meta.id === saved) ? (saved as CompanyId) : DEFAULT_COMPANY;
  });
  useEffect(() => {
    sessionStorage.setItem("hsbus:live:company", company);
  }, [company]);
  const [board, setBoard] = useState<BoardState>({ status: "loading" });
  const restoredOnceRef = useRef(false);
  // 返回实时车辆时恢复滚动位置：只在首次挂载恢复一次，切公司不再触发
  useEffect(() => {
    if (board.status === "ready" && !restoredOnceRef.current) {
      restoredOnceRef.current = true;
      restoreScroll("#/live");
    }
  }, [board.status]);

  const [manualBusy, setManualBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const forceNextRunRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const pagesRef = useRef(1);
  const loadingMoreRef = useRef(false);

  const loadPages = useCallback(
    async (target: CompanyId, pages: number, force: boolean, signal: AbortSignal) => {
      const items: LiveCompanyItem[] = [];
      let updatedAt = new Date().toISOString();
      for (let page = 0; page < pages; page++) {
        const data = await getLive({
          company: target,
          offset: page * PAGE_SIZE,
          limit: PAGE_SIZE,
          refresh: force && page === 0,
          signal,
        });
        const item = data.items.find((entry) => entry.company === target) ?? data.items[0];
        if (!item) throw new Error("网关未返回实时车辆数据");
        items.push(item);
        updatedAt = data.updatedAt;
      }
      return { item: mergeItems(items), updatedAt, pages };
    },
    [],
  );

  const fetchBoard = useCallback(
    async (signal: AbortSignal) => {
      const force = forceNextRunRef.current;
      forceNextRunRef.current = false;
      const pages = board.status === "ready" ? board.pages : 1;
      const { item, updatedAt } = await loadPages(company, pages, force, signal);
      pagesRef.current = pages;
      setBoard({ status: "ready", item, updatedAt, pages });
      setMoreError(null);
    },
    [company, board, loadPages],
  );

  const polling = usePolling(fetchBoard, { intervalMs: REFRESH_MS, enabled: true, resetKey: company });

  useEffect(() => {
    if (!polling.running) setManualBusy(false);
  }, [polling.running]);

  useEffect(() => {
    pagesRef.current = 1;
    setBoard({ status: "loading" });
    setMoreError(null);
    // 切公司：usePolling 的 resetKey 会立即执行一次 fetchBoard
  }, [company]);

  const handleRefresh = (): void => {
    forceNextRunRef.current = true;
    setManualBusy(true);
    polling.refresh();
  };

  const handleSelect = (meta: CompanyMeta): void => {
    if (meta.id === company) return;
    setManualBusy(false);
    setCompany(meta.id);
    // 切换公司回到页面顶部
    window.scrollTo({ top: 0, behavior: "auto" });
  };

  // 无限滚动：哨兵进入视口且还有未扫线路 → 只请求「下一段 offset」追加，避免重复拉全量
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || board.status !== "ready" || !board.item.partial) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (loadingMoreRef.current) return;
        loadingMoreRef.current = true;
        setLoadingMore(true);
        setMoreError(null);
        const offset = board.item ? board.item.linesScanned : 0;
        const controller = new AbortController();
        getLive({ company, offset, limit: PAGE_SIZE, signal: controller.signal })
          .then((data) => {
            const page = data.items.find((entry) => entry.company === company) ?? data.items[0];
            if (!page || page.linesScanned === 0) return;
            setBoard((prev) => {
              if (prev.status !== "ready") return prev;
              const merged = appendPage(prev.item, page);
              return { status: "ready", item: merged, updatedAt: data.updatedAt, pages: Math.max(1, Math.ceil(merged.linesScanned / PAGE_SIZE)) };
            });
          })
          .catch((error: unknown) => {
            if (!controller.signal.aborted) setMoreError(error);
          })
          .finally(() => {
            loadingMoreRef.current = false;
            setLoadingMore(false);
          });
      },
      { rootMargin: "300px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [board, company]);

  const item = board.status === "ready" ? board.item : null;
  const currentMeta = LIVE_COMPANY_TABS.find((meta) => meta.id === company);

  const sortedVehicles = useMemo(() => {
    if (!item) return [];
    return [...item.vehicles].sort((left, right) => {
      const lineLeft = left.lineName ?? "";
      const lineRight = right.lineName ?? "";
      if (lineLeft !== lineRight) return lineLeft.localeCompare(lineRight, "zh-Hans-CN", { numeric: true });
      return (left.plate ?? left.id).localeCompare(right.plate ?? right.id, "zh-Hans-CN", { numeric: true });
    });
  }, [item]);

  const requestError = polling.error !== null && !isAbortError(polling.error) ? polling.error : null;

  return (
    <section className="view live-board" style={companyThemeStyle(company)}>
      <div className="live-board-head">
        <div>
          <h2 className="view-title">实时车辆</h2>
          <p className="live-sub">
            每 {REFRESH_MS / 1000} 秒刷新 · 首屏加载部分线路，向下滚动自动加载其余线路
          </p>
        </div>
        <div className="live-actions">
          <span className="muted tiny">
            {polling.paused ? "页面不可见，自动刷新已暂停" : `${polling.secondsLeft} 秒后自动刷新`}
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleRefresh} disabled={manualBusy}>
            {manualBusy ? "刷新中…" : "刷新"}
          </button>
        </div>
      </div>

      <div className="company-section">
        <div className="company-tabs" role="tablist" aria-label="选择公交公司">
          {LIVE_COMPANY_TABS.map((meta) => (
            <button
              key={meta.id}
              type="button"
              role="tab"
              aria-selected={meta.id === company}
              aria-controls="live-board-panel"
              className={`company-tab${meta.id === company ? " is-active" : ""}`}
              style={companyThemeStyle(meta.id)}
              onClick={() => handleSelect(meta)}
            >
              <span className="company-dot" aria-hidden />
              <span className="company-tab-name">{meta.short}</span>
              <span className="company-tab-id">{meta.id}</span>
            </button>
          ))}
          <span className="company-tabs-hint" aria-hidden>
            {LIVE_COMPANY_TABS.length} 家实时源
          </span>
        </div>
      </div>

      <div id="live-board-panel" className="live-panel">
        {requestError !== null && item === null ? (
          <ErrorPanel
            title="实时车辆加载失败"
            error={requestError}
            onRetry={handleRefresh}
            hint="可能是 API 网关未启动或该公司源站暂时不可达；重试或切换到其它公司。"
          />
        ) : null}

        {board.status === "loading" && requestError === null ? (
          <LoadingSkeleton rows={3} label={`正在加载${currentMeta?.short ?? ""}实时车辆…`} />
        ) : null}

        {item !== null && board.status === "ready" ? (
          <>
            <LiveSummary item={item} updatedAt={board.updatedAt} />

            {requestError !== null ? (
              <div className="alert alert--warning" role="status">
                <strong>实时数据刷新失败：</strong>
                {errorMessage(requestError)}
              </div>
            ) : null}

            {item.unsupportedReason ? (
              <div className="live-unsupported" role="note">
                <strong>{item.short} 的首页看板暂不可用</strong>
                <p>{item.unsupportedReason}</p>
                <p className="muted tiny">可以切换到其它公司，或从「线路总览」进入该公司的线路详情查看。</p>
              </div>
            ) : item.error ? (
              <div className="live-unsupported" role="alert">
                <strong>读取 {item.short} 失败</strong>
                <p>{item.error.message}</p>
                <button type="button" className="btn btn-ghost btn-sm" onClick={handleRefresh}>
                  重试
                </button>
              </div>
            ) : sortedVehicles.length === 0 && !item.partial ? (
              <EmptyState
                icon="🚏"
                title="当前没有在线车辆"
                description="可能已收班，或源站实时接口暂无数据；稍后会自动刷新。"
              />
            ) : (
              <ul className="live-grid">
                {sortedVehicles.map((vehicle) => (
                  <li key={`${vehicle.lineId ?? ""}:${vehicle.id}`}>
                    <LiveVehicleCard vehicle={vehicle} onOpenLine={onOpenLine} />
                  </li>
                ))}
              </ul>
            )}

            {item.partial ? (
              <div ref={sentinelRef} className="live-more" role="status">
                {loadingMore ? `加载中…（已扫 ${item.linesScanned}/${item.linesTotal} 条线路）` : "向下滚动加载更多线路"}
              </div>
            ) : null}

            {moreError !== null ? (
              <div className="alert alert--warning" role="status">
                加载更多失败：{errorMessage(moreError)}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

/** 当前公司统计：共 X 辆车（已扫 N/M 条线路）+ 更新于 HH:mm:ss */
function LiveSummary({ item, updatedAt }: { item: LiveCompanyItem; updatedAt: string }) {
  const scanText = item.unsupportedReason
    ? null
    : `已扫 ${item.linesScanned}/${item.linesTotal} 条线路${item.partial ? "（继续下滑加载更多）" : ""}`;
  return (
    <div className="live-summary">
      <span className="live-count">
        共 <strong>{item.vehicles.length}</strong> 辆车
      </span>
      {scanText ? <span className="live-scan">{scanText}</span> : null}
      <span className="live-updated">更新于 {formatClock(updatedAt)}</span>
    </div>
  );
}
