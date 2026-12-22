/** 站点查询：站名 + 公司选择 → 到站预测/在车列表；company=all 时先模糊搜索再逐公司查站点 */
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Arrival, CompanyId, LineSummary, StationInfo, Vehicle } from "@hsbus/core/types";
import { getStation, searchStations } from "../api.ts";
import { ApiError } from "../lib/api-error.ts";
import { COMPANY_ORDER, LIVE_COMPANY_TABS, getCompanyMeta } from "../lib/companies.ts";
import { companyThemeStyle } from "../lib/style.ts";
import { directionClass, directionLabel, errorMessage, formatClock, formatEta, isAbortError } from "../lib/format.ts";
import { plateLabel, vehiclePlateLabel } from "../lib/vehicle.ts";
import { EmptyState, ErrorPanel, LoadingSkeleton } from "../components/StateViews.tsx";

type CompanyFilter = CompanyId | "all";

interface SubmittedQuery {
  keyword: string;
  company: CompanyFilter;
}

interface StationSection {
  company: CompanyId;
  short: string;
  station?: StationInfo;
  arrivals: Arrival[];
  vehicles: Vehicle[];
  fetchedAt?: string;
  candidates: StationInfo[];
  lines: LineSummary[];
  error?: unknown;
  loading?: boolean;
}

const EXAMPLES = ["火车站", "黄山北站", "屯溪", "休宁"] as const;
/** 「匹配线路」最多铺出来的条数，超出只显示「还有 N 条」，避免一个站刷满屏 chip */
const LINE_CHIP_LIMIT = 12;

/** 指定公司：直接站名查询；全部公司：先 /api/search 找站，再按公司并发查站 */
async function runStationQuery(
  keyword: string,
  company: CompanyFilter,
  signal: AbortSignal,
): Promise<StationSection[]> {
  if (company !== "all") {
    const data = await getStation({ company, stationName: keyword }, signal);
    return [
      {
        company,
        short: getCompanyMeta(company)?.short ?? company,
        ...(data.station ? { station: data.station } : {}),
        arrivals: Array.isArray(data.arrivals) ? data.arrivals : [],
        vehicles: Array.isArray(data.vehicles) ? data.vehicles : [],
        ...(typeof data.fetchedAt === "string" ? { fetchedAt: data.fetchedAt } : {}),
        candidates: [],
        lines: [],
      },
    ];
  }

  const search = await searchStations(keyword, "all", signal);
  // 保留有 error 的源：即使该源没有返回站点/线路，也要在结果区明确显示「该源查询失败」
  const items = search.items.filter(
    (item) => (item.stations?.length ?? 0) > 0 || (item.lines?.length ?? 0) > 0 || item.error,
  );

  return Promise.all(
    items.map(async (item): Promise<StationSection> => {
      const base: StationSection = {
        company: item.company,
        short: item.short || getCompanyMeta(item.company)?.short || item.company,
        arrivals: [],
        vehicles: [],
        candidates: Array.isArray(item.stations) ? item.stations : [],
        lines: Array.isArray(item.lines) ? item.lines : [],
      };
      if (item.error) return { ...base, error: ApiError.fromPayload(item.error) };
      const firstStation = base.candidates[0];
      if (!firstStation) return base;
      try {
        const data = await getStation({ company: item.company, stationId: firstStation.nativeId }, signal);
        // 按 stationId 查询时网关只回占位站点（name=id、point 0,0），这里保留搜索到的真实站点信息
        return {
          ...base,
          station: firstStation,
          arrivals: Array.isArray(data.arrivals) ? data.arrivals : [],
          vehicles: Array.isArray(data.vehicles) ? data.vehicles : [],
          ...(typeof data.fetchedAt === "string" ? { fetchedAt: data.fetchedAt } : {}),
        };
      } catch (error: unknown) {
        if (isAbortError(error)) throw error;
        return { ...base, error };
      }
    }),
  );
}

interface StationSectionCardProps {
  section: StationSection;
  onPickCandidate: (company: CompanyId, station: StationInfo) => void;
}

function StationSectionCard({ section, onPickCandidate }: StationSectionCardProps) {
  return (
    <section className="station-section" style={companyThemeStyle(section.company)}>
      <header className="station-section-head">
        <span className="company-badge">{section.short}</span>
        <h3 className="station-section-title">{section.station?.name ?? "线路匹配"}</h3>
        {section.fetchedAt ? <span className="muted tiny">更新于 {formatClock(section.fetchedAt)}</span> : null}
      </header>

      {section.loading ? <p className="muted">正在查询该站…</p> : null}
      {section.error ? (
        <div className="section-error" role="alert">
          {errorMessage(section.error)}
        </div>
      ) : null}

      {section.candidates.length > 1 ? (
        <div className="candidate-list">
          <span className="candidate-label">匹配站点</span>
          {section.candidates.map((station) => (
            <button
              key={station.id}
              type="button"
              className={`candidate-chip${section.station?.id === station.id ? " is-active" : ""}`}
              onClick={() => onPickCandidate(section.company, station)}
            >
              {station.name}
            </button>
          ))}
        </div>
      ) : null}

      {section.lines.length > 0 ? (
        <div className="candidate-list">
          <span className="candidate-label">匹配线路</span>
          {section.lines.slice(0, LINE_CHIP_LIMIT).map((line) => (
            <span key={line.id} className="line-match-chip">
              {line.name} · {directionLabel(line.direction)}
            </span>
          ))}
          {section.lines.length > LINE_CHIP_LIMIT ? (
            <span className="candidate-label">还有 {section.lines.length - LINE_CHIP_LIMIT} 条</span>
          ) : null}
        </div>
      ) : null}

      {section.station ? (
        <>
          <div className="arrival-grid">
            {section.arrivals.length === 0 ? (
              <p className="muted">暂无到站预测（可能已收班，或该源不提供本站预测）。</p>
            ) : (
              section.arrivals.map((arrival, index) => (
                <div className="arrival-card" key={`${arrival.lineId ?? arrival.lineName ?? "line"}:${index}`}>
                  <span className="arrival-card-line">
                    {arrival.lineName ?? "未知线路"}
                    {arrival.direction !== undefined ? (
                      <span className={`direction-pill ${directionClass(arrival.direction)}`}>
                        {directionLabel(arrival.direction)}
                      </span>
                    ) : null}
                  </span>
                  <span className="arrival-card-eta">{formatEta(arrival)}</span>
                  {arrival.plate || arrival.vehicleId || typeof arrival.distanceM === "number" ? (
                    <span className="arrival-card-sub">
                      {plateLabel(arrival.plate, arrival.vehicleId)}
                      {typeof arrival.distanceM === "number" ? ` · ${Math.round(arrival.distanceM)} 米` : ""}
                    </span>
                  ) : null}
                </div>
              ))
            )}
          </div>

          {section.vehicles.length > 0 ? (
            <div className="section-vehicles">
              <span className="candidate-label">在车</span>
              {section.vehicles.map((vehicle) => (
                <span className="vehicle-chip" key={vehicle.id}>
                  {vehiclePlateLabel(vehicle)}
                  {typeof vehicle.stopIndex === "number" ? ` · 第 ${vehicle.stopIndex} 站` : ""}
                </span>
              ))}
            </div>
          ) : null}
        </>
      ) : section.lines.length === 0 && !section.error ? (
        <p className="muted">该站暂无线路数据。</p>
      ) : null}
    </section>
  );
}

interface StationViewProps {
  initialKeyword: string;
}

/** 下拉只放区域名：coverage 后半段的线路数与口径留给总览/关于页，整句塞进原生 option 会撑破宽度 */
function areaOf(coverage: string | undefined, id: string): string {
  const text = coverage ?? id;
  return (text.split(/[（(·]/)[0] ?? "").trim() || text;
}

export function StationView({ initialKeyword }: StationViewProps) {
  const [keyword, setKeyword] = useState(initialKeyword);
  const [company, setCompany] = useState<CompanyFilter>("all");
  const [submitted, setSubmitted] = useState<SubmittedQuery | null>(() => {
    const initial = initialKeyword.trim();
    return initial ? { keyword: initial, company: "all" } : null;
  });
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">(() =>
    initialKeyword.trim() ? "loading" : "idle",
  );
  const [sections, setSections] = useState<StationSection[]>([]);
  const [searchError, setSearchError] = useState<unknown>(null);

  // 从总览「搜站点」跳转过来时带上关键词
  useEffect(() => {
    const next = initialKeyword.trim();
    if (!next) return;
    setKeyword(next);
    setSubmitted((prev) => (prev && prev.keyword === next ? prev : { keyword: next, company: "all" }));
  }, [initialKeyword]);

  useEffect(() => {
    if (!submitted) return;
    const controller = new AbortController();
    let alive = true;
    setStatus("loading");
    setSearchError(null);
    setSections([]);
    runStationQuery(submitted.keyword, submitted.company, controller.signal)
      .then((results) => {
        if (!alive) return;
        setSections(results);
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setSearchError(error);
        setStatus("error");
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [submitted]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = keyword.trim();
    if (!trimmed) return;
    setSubmitted({ keyword: trimmed, company });
  };

  const runExample = (example: string): void => {
    setKeyword(example);
    setSubmitted({ keyword: example, company });
  };

  const handlePickCandidate = useCallback(async (targetCompany: CompanyId, station: StationInfo) => {
    setSections((prev) =>
      prev.map((section) =>
        section.company === targetCompany ? { ...section, loading: true, error: undefined } : section,
      ),
    );
    try {
      const data = await getStation({ company: targetCompany, stationId: station.nativeId });
      setSections((prev) =>
        prev.map((section) =>
          section.company === targetCompany
            ? {
                ...section,
                // 同上：站点名称等以候选站点为准，接口只用来取到站预测
                station,
                arrivals: Array.isArray(data.arrivals) ? data.arrivals : [],
                vehicles: Array.isArray(data.vehicles) ? data.vehicles : [],
                fetchedAt: typeof data.fetchedAt === "string" ? data.fetchedAt : section.fetchedAt,
                loading: false,
                error: undefined,
              }
            : section,
        ),
      );
    } catch (error: unknown) {
      setSections((prev) =>
        prev.map((section) =>
          section.company === targetCompany ? { ...section, loading: false, error } : section,
        ),
      );
    }
  }, []);

  return (
    <section className="view station-view">
      <div className="view-head">
        <h2 className="view-title">站点查询</h2>
        <p className="view-desc">
          按站名查询到站预测与在线车辆。默认聚合 {LIVE_COMPANY_TABS.length} 家可用源，也可以指定单一公司减少等待。
        </p>
      </div>

      <form className="station-form" role="search" onSubmit={handleSubmit}>
        <label className="field">
          <span className="field-label">站点名称</span>
          <input
            className="input"
            type="search"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="如：火车站 / 黄山北站 / 屯溪"
            aria-label="站点名称"
          />
        </label>
        <label className="field">
          <span className="field-label">公司</span>
          <select
            className="select"
            value={company}
            onChange={(event) => {
              const value = event.target.value;
              setCompany(value === "all" ? "all" : (value as CompanyId));
            }}
          >
            <option value="all">全部公司（聚合）</option>
            {COMPANY_ORDER.map((id) => {
              const meta = getCompanyMeta(id);
              return meta ? (
                <option key={id} value={id}>
                  {meta.short} · {areaOf(meta.coverage, id)}
                </option>
              ) : null;
            })}
          </select>
        </label>
        <button type="submit" className="btn btn-primary station-submit">
          查询
        </button>
      </form>

      {status === "idle" ? (
        <EmptyState
          icon="🔍"
          title="输入站名开始查询"
          description={
            <>
              支持模糊匹配，例如「火车站」。也可以指定公司，避免聚合查询等待所有源。
              <div className="example-row">
                {EXAMPLES.map((example) => (
                  <button key={example} type="button" className="example-chip" onClick={() => runExample(example)}>
                    {example}
                  </button>
                ))}
              </div>
            </>
          }
        />
      ) : null}

      {status === "loading" ? (
        <LoadingSkeleton rows={3} label={`正在查询「${submitted?.keyword ?? ""}」…`} />
      ) : null}

      {status === "error" ? (
        <ErrorPanel
          title="站点查询失败"
          error={searchError}
          onRetry={() => setSubmitted((prev) => (prev ? { ...prev } : prev))}
          hint="聚合查询允许单个源失败，可重试或指定单一公司。"
        />
      ) : null}

      {status === "ready" && sections.length === 0 ? (
        <EmptyState
          icon="🚏"
          title={`没有找到「${submitted?.keyword ?? ""}」相关的站点或线路`}
          description="换个关键词试试，或指定公司确认该区域是否覆盖。"
        />
      ) : null}

      {status === "ready" && sections.length > 0 ? (
        <div className="station-sections">
          {sections.map((section) => (
            <StationSectionCard key={section.company} section={section} onPickCandidate={handlePickCandidate} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
