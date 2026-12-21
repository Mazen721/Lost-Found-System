import { AlertTriangle, Home, RotateCw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('Unhandled UI error', error, errorInfo);
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        dir="rtl"
        className="mx-auto flex min-h-[280px] w-full max-w-xl flex-1 flex-col items-center justify-center gap-4 rounded-xl border border-destructive/20 bg-card px-6 py-10 text-center shadow-panel"
      >
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <AlertTriangle className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
        </span>
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold text-foreground">حدث خطأ غير متوقع في الواجهة</h1>
          <p className="mx-auto max-w-md text-sm leading-relaxed text-muted-foreground">
            نعتذر عن ذلك. يمكنك إعادة المحاولة أو العودة إلى الصفحة الرئيسية.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button type="button" onClick={this.handleRetry}>
            <RotateCw className="h-4 w-4" aria-hidden="true" />
            إعادة المحاولة
          </Button>
          <Button asChild variant="outline">
            <a href="/">
              <Home className="h-4 w-4" aria-hidden="true" />
              العودة للرئيسية
            </a>
          </Button>
        </div>
      </div>
    );
  }
}
