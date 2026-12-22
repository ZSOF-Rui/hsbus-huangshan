/**
 * 通用轮询 hook。
 *
 * - 立即执行一次，之后每 `intervalMs` 执行一次；
 * - 页面不可见（document.visibilityState === "hidden"）时暂停，回到前台立即补一次；
 * - `resetKey` 变化时重置计时并立即重新执行（切线路/方向/手动刷新）；
 * - 组件卸载时中止在途请求并清理定时器；
 * - 返回剩余秒数（用于「x 秒后自动刷新」倒计时）与最近一次成功时间。
 */
import { useCallback, useEffect, useRef, useState } from "react";

export interface UsePollingOptions {
  /** 轮询间隔（毫秒） */
  intervalMs: number;
  /** 是否启用（例如线路详情还没加载完时可先不轮询） */
  enabled: boolean;
  /** 参数指纹：变化时重启轮询 */
  resetKey?: string;
}

export interface PollingState {
  /** 距离下一次自动刷新还有多少秒 */
  secondsLeft: number;
  /** 页面不可见导致暂停 */
  paused: boolean;
  /** 是否正在请求 */
  running: boolean;
  /** 最近一次成功的时间戳（毫秒） */
  lastUpdated: number | null;
  /** 最近一次失败的错误（保留旧数据时 UI 用来显示告警条） */
  error: unknown;
  /** 手动立即刷新并重置倒计时 */
  refresh: () => void;
}

export function usePolling(
  task: (signal: AbortSignal) => Promise<void>,
  options: UsePollingOptions,
): PollingState {
  const { intervalMs, enabled, resetKey = "" } = options;
  const totalSeconds = Math.max(1, Math.round(intervalMs / 1000));

  const taskRef = useRef(task);
  const runRef = useRef<(() => void) | null>(null);
  const resetRef = useRef<(() => void) | null>(null);

  const [secondsLeft, setSecondsLeft] = useState(totalSeconds);
  const [paused, setPaused] = useState(false);
  const [running, setRunning] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);

  // 每次渲染都把最新任务写进 ref，避免把 task 放进 effect 依赖导致轮询被反复重启
  useEffect(() => {
    taskRef.current = task;
  }, [task]);

  useEffect(() => {
    if (!enabled) {
      setSecondsLeft(totalSeconds);
      setPaused(false);
      return;
    }

    let disposed = false;
    let remain = totalSeconds;
    let timer: number | undefined;
    let inflight = false;
    let controller = new AbortController();

    setSecondsLeft(totalSeconds);
    setError(null);

    const stopTimer = (): void => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };

    const run = (): void => {
      if (disposed || inflight) return;
      inflight = true;
      setRunning(true);
      const local = controller;
      taskRef.current(local.signal)
        .then(() => {
          if (!disposed) {
            setLastUpdated(Date.now());
            setError(null);
          }
        })
        .catch((err: unknown) => {
          if (!disposed && !local.signal.aborted) setError(err);
        })
        .finally(() => {
          inflight = false;
          if (!disposed) setRunning(false);
        });
    };

    const startTimer = (): void => {
      stopTimer();
      timer = window.setInterval(() => {
        if (disposed) return;
        if (document.visibilityState === "hidden") return;
        remain -= 1;
        if (remain <= 0) {
          remain = totalSeconds;
          run();
        }
        setSecondsLeft(remain);
      }, 1000);
    };

    runRef.current = () => {
      remain = totalSeconds;
      setSecondsLeft(totalSeconds);
      run();
    };
    resetRef.current = () => {
      remain = totalSeconds;
      setSecondsLeft(totalSeconds);
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") {
        // 页面不可见：暂停计时，不再发起新请求（在途请求允许自然结束）
        stopTimer();
        setPaused(true);
      } else {
        setPaused(false);
        remain = totalSeconds;
        setSecondsLeft(totalSeconds);
        startTimer();
        run();
      }
    };

    if (document.visibilityState === "visible") {
      setPaused(false);
      startTimer();
      run();
    } else {
      setPaused(true);
    }

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      stopTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controller.abort();
      controller = new AbortController();
      runRef.current = null;
      resetRef.current = null;
    };
  }, [enabled, intervalMs, totalSeconds, resetKey]);

  const refresh = useCallback(() => {
    if (!enabled) return;
    resetRef.current?.();
    runRef.current?.();
  }, [enabled]);

  return { secondsLeft, paused, running, lastUpdated, error, refresh };
}
