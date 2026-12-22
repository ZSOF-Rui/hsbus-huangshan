/**
 * 列表页滚动位置记忆：从线路列表进详情，返回时恢复到离开前的位置（而不是回顶/主页）。
 * 用 sessionStorage 按 hash 记录；列表数据异步渲染，restore 会等页面高度足够再滚。
 */
const KEY = "hsbus:scroll-positions";

function read(): Record<string, number> {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function write(map: Record<string, number>): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 离开列表页（进详情）时记录当前位置 */
export function rememberScroll(hash: string = window.location.hash): void {
  const key = hash === "" ? "#/" : hash;
  const map = read();
  map[key] = window.scrollY;
  write(map);
}

/** 回到列表页后恢复位置：等异步列表渲染出足够高度再滚，最多等 2 秒 */
export function restoreScroll(hash: string = window.location.hash): void {
  const key = hash === "" ? "#/" : hash;
  const target = read()[key];
  if (!target || target <= 0) return;
  let tries = 0;
  const tick = (): void => {
    const enough = document.body.scrollHeight >= target + window.innerHeight * 0.5;
    if (enough || tries >= 120) {
      window.scrollTo(0, target);
      return;
    }
    tries += 1;
    window.setTimeout(tick, 16);
  };
  tick();
}
