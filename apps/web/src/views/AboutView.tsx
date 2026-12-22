/** 关于 / 数据源：9 家公司状态表、能力位、数据来源声明、高德 key 指引、缓存与限速说明 */
import { useEffect, useMemo, useState } from "react";
import type { CompanyMeta } from "@hsbus/core/types";
import type { HealthData } from "@hsbus/core/api";
import { API_BASE, getCompanies, getHealth } from "../api.ts";
import { COMPANIES, familyLabel, sortCompanies, statusLabel } from "../lib/companies.ts";
import { errorMessage, formatDateTime } from "../lib/format.ts";
import { hasAmapKey, isDesktopApp, requestKeySettings, resolveAmapKey } from "../lib/amap-loader.ts";

const CAPABILITY_COLUMNS: Array<{ key: keyof CompanyMeta["supports"]; label: string }> = [
  { key: "lines", label: "线路" },
  { key: "lineDetail", label: "详情" },
  { key: "vehicles", label: "实时" },
  { key: "arrivals", label: "到站" },
  { key: "stationSearch", label: "搜站" },
];

export function AboutView() {
  const [health, setHealth] = useState<HealthData | null>(null);
  const [companies, setCompanies] = useState<CompanyMeta[]>(() => [...COMPANIES]);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState<boolean | null>(null);
  const [gatewayError, setGatewayError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    void (async () => {
      const [healthResult, companiesResult] = await Promise.allSettled([
        getHealth(controller.signal),
        getCompanies(controller.signal),
      ]);
      if (!alive) return;
      const errors: unknown[] = [];
      if (healthResult.status === "fulfilled") setHealth(healthResult.value);
      else errors.push(healthResult.reason);
      if (companiesResult.status === "fulfilled" && companiesResult.value.companies.length > 0) {
        setCompanies(companiesResult.value.companies);
      } else if (companiesResult.status === "rejected") {
        errors.push(companiesResult.reason);
      }
      setOnline(errors.length === 0);
      if (errors.length > 0) setGatewayError(errors[0]);
      setLoading(false);
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, []);

  const orderedCompanies = useMemo(() => sortCompanies(companies), [companies]);
  const liveCount = orderedCompanies.filter((meta) => meta.status === "live").length;
  const unavailableCount = orderedCompanies.length - liveCount;
  const liveLabel = orderedCompanies
    .filter((meta) => meta.status === "live")
    .map((meta) => `${meta.id} ${meta.short}`)
    .join(" / ");

  return (
    <section className="view about-view">
      <div className="view-head">
        <h2 className="view-title">关于 / 数据源</h2>
        <p className="view-desc">
          黄山市 {orderedCompanies.length} 家公交公司中，{liveCount} 家源站可用（{liveLabel}），其余 {unavailableCount} 家暂不可用（源站平台侧不可达，不代表这些公司已停运）。
        </p>
      </div>

      <div className={`about-status${online === false ? " is-offline" : ""}`} role="status">
        {loading ? (
          <>
            <span className="spinner" aria-hidden />
            正在读取网关状态…
          </>
        ) : online ? (
          <>
            <span className="status-dot is-live" aria-hidden />
            网关在线：{health?.name ?? "hsbus-api"} v{health?.version ?? "?"} · {formatDateTime(health?.time)}
          </>
        ) : (
          <>
            <span className="status-dot is-off" aria-hidden />
            网关暂不可用：{errorMessage(gatewayError)}。下表使用前端内置的源站元数据，在线能力以网关恢复后为准。
          </>
        )}
      </div>

      <section className="about-card">
        <h3>公司状态一览</h3>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">编号</th>
                <th scope="col">公司</th>
                <th scope="col">平台家族</th>
                <th scope="col">覆盖范围</th>
                {CAPABILITY_COLUMNS.map((column) => (
                  <th scope="col" key={column.key}>
                    {column.label}
                  </th>
                ))}
                <th scope="col">状态</th>
              </tr>
            </thead>
            <tbody>
              {orderedCompanies.map((meta) => (
                <tr key={meta.id} className={meta.status === "live" ? "is-live" : "is-offline"}>
                  <td className="mono">{meta.id}</td>
                  <td>
                    <span className="table-company">{meta.short}</span>
                    <span className="table-company-full">{meta.name}</span>
                  </td>
                  <td>{familyLabel(meta.family)}</td>
                  <td>{meta.coverage ?? "—"}</td>
                  {CAPABILITY_COLUMNS.map((column) => (
                    <td key={column.key} className="cap-cell">
                      <span className={meta.supports[column.key] ? "cap cap--yes" : "cap cap--no"}>
                        {meta.supports[column.key] ? "✓" : "—"}
                      </span>
                    </td>
                  ))}
                  <td>
                    <span className={`status-dot ${meta.status === "live" ? "is-live" : "is-off"}`} aria-hidden />
                    {statusLabel(meta)}
                  </td>
                </tr>
              ))}
              {orderedCompanies
                .filter((meta) => meta.status !== "live" && meta.reason)
                .map((meta) => (
                  <tr key={`${meta.id}-reason`} className="reason-row">
                    <td colSpan={10}>
                      <strong>{meta.short}：</strong>
                      {meta.reason}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <p className="about-note">
          03/06 的「不可用」是源站平台把请求 302 到内网 IP 导致的，公网环境无法匿名取数。07 祁门于 2026-10-21 恢复公网访问并接入，09 黄山区走其微信小程序的公开查询接口。聚合站不展示不可用源的数据，但会在总览里明确标注原因，避免被误认为漏数据。
        </p>
      </section>

      <section className="about-card">
        <h3>数据来源与架构</h3>
        <ul className="prose-list">
          <li>浏览器只请求本站统一的 <code>/api/*</code> 网关（Cloudflare Workers 或 Node 生产服务器），由网关按需限速拉取 {liveCount} 家源站的公开查询接口，再归一化为统一数据模型。</li>
          <li>前端不直连任何源站，不携带、不暴露任何 <code>Authorization</code> / token；坐标在网关侧统一转成 GCJ-02（高德坐标系）。</li>
          <li>页面上的实时车辆、到站预测都来自源站公开接口，可能存在延迟或缺失；「无车辆」通常是深夜收班，不是故障。</li>
        </ul>
        <ul className="api-list">
          <li>
            <code>GET /api/health</code> 健康检查与各源配置
          </li>
          <li>
            <code>GET /api/companies</code> 全部公司元数据（含不可用原因）
          </li>
          <li>
            <code>GET /api/lines?company=01</code> 线路列表
          </li>
          <li>
            <code>GET /api/line?company=01&amp;lineId=…&amp;direction=0</code> 线路详情（站点 + 轨迹）
          </li>
          <li>
            <code>GET /api/realtime?company=01&amp;lineId=…&amp;direction=0</code> 实时车辆
          </li>
          <li>
            <code>GET /api/station?company=01&amp;stationName=…</code> 站点到站预测
          </li>
          <li>
            <code>GET /api/search?q=火车站&amp;company=all</code> 站点模糊搜索 + 线路名匹配
          </li>
        </ul>
        <p className="about-note mono">
          当前 API 地址：{API_BASE || "同源 /api（由本站网关提供；vite 开发/预览时反代到本机网关）"}
        </p>
      </section>

      <section className="about-card">
        <h3>高德地图 key</h3>
        <p>
          地图使用高德 JS API 2.0，通过 <code>@amap/amap-jsapi-loader</code> 按需加载，源码里不出现任何 key。当前状态：
          <span className={`cap ${hasAmapKey() ? "cap--yes" : "cap--no"}`}>
            {hasAmapKey() ? (resolveAmapKey().source === "desktop" ? "已配置（本机填写）" : "已配置（构建注入）") : "未配置"}
          </span>
        </p>
        {isDesktopApp() ? (
          <>
            <p>
              桌面版不内置任何 key，只能使用你自己的高德「Web端(JS API)」key；它保存在本机用户目录的
              <code>config.json</code>，不会上传。
            </p>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => requestKeySettings()}>
              {hasAmapKey() ? "更换高德 Key" : "填写高德 Key"}
            </button>
            <p className="map-state-desc">也可以在主界面按 Ctrl+Shift+K 打开同一个窗口。</p>
          </>
        ) : (
          <ol className="prose-list ordered">
            <li>
              打开 <code>console.amap.com/dev/key/app</code>，创建应用并添加 key，服务平台选择「Web端(JS API)」。
            </li>
            <li>
              复制 <code>apps/web/.env.example</code> 为 <code>apps/web/.env.local</code>，填写 <code>VITE_AMAP_KEY</code>。
            </li>
            <li>
              2021 年之后申请的 key 需要配套安全密钥，填 <code>VITE_AMAP_SECURITY_CODE</code>；前端会在加载脚本前设置
              <code>window._AMapSecurityConfig</code>。
            </li>
            <li>重启开发服务（或重新构建）后生效；未配置时地图自动降级为站点列表，不影响其它功能。</li>
          </ol>
        )}
      </section>

      <section className="about-card">
        <h3>缓存与限速</h3>
        <ul className="prose-list">
          <li>
            网关对同一份数据只做有限次穿透源站的缓存：线路列表与线路详情 1 小时、实时车辆 8 秒、到站预测 15 秒、站点搜索 5 分钟，首页实时看板 20 秒（线路总览「每线在途」60 秒）。
          </li>
          <li>前端对线路列表再做 5 分钟客户端缓存，切公司 Tab 不重复请求。</li>
          <li>详情页实时数据 10 秒轮询；页面不可见（切后台/锁屏）时自动暂停，回到前台补一次。</li>
          <li>05 休宁源站每次查询都渲染整页 HTML，请求成本高，请勿手动高频刷新。</li>
        </ul>
      </section>

      <section className="about-card">
        <h3>免责声明与已知限制</h3>
        <ul className="prose-list">
          <li>本站是非官方的个人学习项目，仅用于学习与技术验证，不提供任何商业服务，数据版权归各公交公司所有。</li>
          <li>数据来自各公司公开查询页面/接口，可能随时变更、延迟或中断；不保证准确性，出行请以官方渠道为准。</li>
          <li>03 歙县城市、06 黟县两家源站不可用（302 到内网 IP），按项目规则只如实展示原因，不伪造数据；09 黄山区走其微信小程序接口，实时数据是站点级（某站「已到站/即将到站」），不是车辆 GPS 轨迹。</li>
          <li>
            04/05/07/08 的源站不下发站点坐标：坐标由高德「Web服务」POI/地理编码离线核对后内置（核对表生成于 2026-10-22）。按源站站名计，覆盖 04 350/395、05 298/341、07 321/382、08 111/112；剩下 150 个站名（多是高德只给得出同名异地、或一个乡镇好几个同名站的）按「无坐标」显示，离本线路走廊几十公里的孤立错点已置空、不画到地图上。09 的坐标由源站实时下发（2026-10-22 实测：169 个线路站名里 41 个带坐标），体检未发现偏移。线路走向来自高德驾车路径规划（04 36、05 44、07 88、08 10、09 30 个方向；坐标够画的方向已全部有走向，走向与站点复核过、不再整条偏离），是近似走向，不代表公交真实行驶轨迹。
          </li>
          <li>深夜至凌晨通常无运营车辆，实时车辆/到站预测为空属正常现象。</li>
        </ul>
      </section>
    </section>
  );
}
