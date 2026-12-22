/** 通用状态视图：加载骨架 / 错误面板 / 空态，保证每个数据视图都有三态 */
import type { ReactNode } from "react";
import { ApiError } from "../lib/api-error.ts";
import { errorMessage } from "../lib/format.ts";

interface LoadingSkeletonProps {
  /** 骨架卡片数量 */
  rows?: number;
  label?: string;
}

export function LoadingSkeleton({ rows = 5, label = "加载中…" }: LoadingSkeletonProps) {
  return (
    <div className="state-panel state-panel--loading" aria-busy="true" aria-live="polite">
      <div className="loading-label">
        <span className="spinner" aria-hidden />
        {label}
      </div>
      <div className="skeleton-list">
        {Array.from({ length: rows }, (_, index) => (
          <div className="skeleton-card" key={index}>
            <div className="skeleton-line w60" />
            <div className="skeleton-line w90" />
            <div className="skeleton-line w40" />
          </div>
        ))}
      </div>
    </div>
  );
}

interface ErrorPanelProps {
  error: unknown;
  title?: string;
  hint?: ReactNode;
  onRetry?: () => void;
}

export function ErrorPanel({ error, title = "加载失败", hint, onRetry }: ErrorPanelProps) {
  const code = error instanceof ApiError ? `${error.code}${error.status !== undefined ? ` · HTTP ${error.status}` : ""}` : null;
  return (
    <div className="state-panel state-panel--error" role="alert">
      <div className="state-icon" aria-hidden>
        ⚠️
      </div>
      <div className="state-body">
        <h3 className="state-title">{title}</h3>
        <p className="state-desc">{errorMessage(error)}</p>
        {code ? <p className="state-code">错误码：{code}</p> : null}
        {hint ? <p className="state-hint">{hint}</p> : null}
        {onRetry ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
            重试
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  icon?: string;
  action?: ReactNode;
}

export function EmptyState({ title, description, icon = "🚏", action }: EmptyStateProps) {
  return (
    <div className="state-panel state-panel--empty">
      <div className="state-icon" aria-hidden>
        {icon}
      </div>
      <div className="state-body">
        <h3 className="state-title">{title}</h3>
        {description ? <p className="state-desc">{description}</p> : null}
        {action ? <div className="state-actions">{action}</div> : null}
      </div>
    </div>
  );
}
