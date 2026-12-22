/** 顶栏：品牌 + 主导航（视图切换通过 hash 完成）；桌面版多一个「地图 Key」入口 */
import type { ViewName } from "../lib/routes.ts";
import { LIVE_COMPANY_TABS } from "../lib/companies.ts";
import { isDesktopApp, requestKeySettings } from "../lib/amap-loader.ts";

interface HeaderProps {
  active: ViewName;
  onNavigate: (hash: string) => void;
}

interface NavItem {
  key: string;
  label: string;
  hash: string;
  active: boolean;
}

export function Header({ active, onNavigate }: HeaderProps) {
  const items: NavItem[] = [
    { key: "overview", label: "线路总览", hash: "#/", active: active === "overview" || active === "line" },
    { key: "live", label: "实时车辆", hash: "#/live", active: active === "live" },
    { key: "station", label: "站点查询", hash: "#/station", active: active === "station" },
    { key: "about", label: "关于 / 数据源", hash: "#/about", active: active === "about" },
  ];
  const desktop = isDesktopApp();

  return (
    <header className="app-header">
      <div className="app-header-inner">
        <button type="button" className="brand" onClick={() => onNavigate("#/")} aria-label="黄山公交聚合查询，返回线路总览">
          <img className="brand-logo" src={`${import.meta.env.BASE_URL}logo.png`} alt="" aria-hidden />
          <span className="brand-text">
            <span className="brand-title">黄山公交聚合查询</span>
            <span className="brand-sub">{LIVE_COMPANY_TABS.length} 家实时源 · 一个页面查全市</span>
          </span>
        </button>
        <nav className="top-nav" aria-label="主导航">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-btn${item.active ? " is-active" : ""}`}
              aria-current={item.active ? "page" : undefined}
              onClick={() => onNavigate(item.hash)}
            >
              {item.label}
            </button>
          ))}
          {desktop ? (
            <button type="button" className="nav-btn" onClick={() => requestKeySettings()}>
              地图 Key
            </button>
          ) : null}
        </nav>
      </div>
    </header>
  );
}
