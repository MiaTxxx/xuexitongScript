import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || String(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[renderer:ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        className="w-full h-full flex flex-col items-center justify-center p-6 text-center gap-3"
        style={{ background: 'var(--fl-canvas)', color: 'var(--fl-text)' }}
      >
        <AlertCircle size={32} style={{ color: 'var(--fl-err)' }} />
        <div className="text-[15px] font-semibold">界面渲染遇到意外异常</div>
        <div className="text-[12.5px] max-w-[460px] break-all selectable" style={{ color: 'var(--fl-text-secondary)' }}>
          {this.state.message || '未知渲染错误'}
        </div>
        <button
          type="button"
          className="fl-btn fl-btn-primary mt-1"
          onClick={() => window.location.reload()}
        >
          <RefreshCw size={14} />
          重新加载界面
        </button>
      </div>
    );
  }
}
