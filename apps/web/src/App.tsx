/** 应用入口：hash 路由 + 顶部导航 + 五个视图 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CompanyId, Direction } from "@hsbus/core/types";
import { Header } from "./components/Header.tsx";
import { OverviewView } from "./views/OverviewView.tsx";
import { LiveBoardView } from "./views/LiveBoardView.tsx";
import { LineDetailView } from "./views/LineDetailView.tsx";
import { StationView } from "./views/StationView.tsx";
import { AboutView } from "./views/AboutView.tsx";
import { parseHash, routeToHash } from "./lib/routes.ts";
import { rememberScroll } from "./lib/scroll-memory.ts";
import type { AppRoute, ViewName } from "./lib/routes.ts";

export function App() {
  const [route, setRoute] = useState<AppRoute>(() => parseHash(window.location.hash));
  // 详情页的「返回」回到进入时的列表（实时看板 / 线路总览）
  const listHashRef = useRef<string>("#/");

  useEffect(() => {
    // 空 hash 规范成 #/，避免刷新后地址栏不一致
    if (!window.location.hash) {
      window.history.replaceState(null, "", "#/");
    }
    const onHashChange = (): void => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((hash: string) => {
    if (window.location.hash === hash) return;
    window.location.hash = hash;
  }, []);

  const openLine = useCallback(
    (company: CompanyId, lineId: string, direction: Direction) => {
      // 记住列表页当前位置，详情返回时恢复（不回顶/不回主页）
      rememberScroll();
      navigate(routeToHash({ name: "line", company, lineId, direction }));
    },
    [navigate],
  );

  // 记录最近一次列表视图，详情页返回时用
  if (route.name === "live") listHashRef.current = "#/live";
  if (route.name === "overview") listHashRef.current = "#/";
  const listHash = listHashRef.current;
  // 详情页高亮来源视图（从实时车辆进入亮「实时车辆」，从总览进入亮「线路总览」）
  const headerActive: ViewName =
    route.name === "line" ? (listHash === "#/" ? "overview" : "live") : route.name;

  return (
    <div className="app">
      <Header active={headerActive} onNavigate={navigate} />
      <main className="app-main">
        {route.name === "live" ? <LiveBoardView onOpenLine={openLine} /> : null}

        {route.name === "overview" ? (
          <OverviewView
            onOpenLine={openLine}
            onSearchStation={(keyword) => navigate(routeToHash({ name: "station", keyword }))}
          />
        ) : null}

        {route.name === "line" ? (
          <LineDetailView
            // 注意：key 不含 direction —— 上下行切换复用同一个组件实例，避免重建导致页面滚回顶部
            key={`${route.company}:${route.lineId}`}
            company={route.company}
            lineId={route.lineId}
            direction={route.direction}
            onBack={() => navigate(listHash)}
            backLabel={listHash === "#/" ? "返回线路总览" : "返回实时车辆"}
            onDirectionChange={(direction) =>
              navigate(routeToHash({ name: "line", company: route.company, lineId: route.lineId, direction }))
            }
          />
        ) : null}

        {route.name === "station" ? <StationView initialKeyword={route.keyword} /> : null}

        {route.name === "about" ? <AboutView /> : null}
      </main>

      <footer className="app-footer">
        <p>黄山公交聚合查询 · 个人学习项目，非官方站点，数据版权归各公交公司所有</p>
        <p className="footer-sub">
          实时数据按需限速拉取，请勿高频请求 ·{" "}
          <button type="button" className="link-btn" onClick={() => navigate("#/about")}>
            数据来源与说明
          </button>
        </p>
      </footer>
    </div>
  );
}
