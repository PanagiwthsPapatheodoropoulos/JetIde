import React, { Component, ErrorInfo, ReactNode } from 'react';
import { reportRendererError } from '../../utils/reportError';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
    reportRendererError('error', error.message, error.stack || errorInfo.componentStack || undefined);
  }

  public render() {
    if (this.state.hasError) {
      const isChunkError = /dynamically imported module|Importing a module script failed/i.test(
        this.state.error?.message || ''
      );

      return (
        <div className="flex-1 bg-jb-bg text-jb-text p-8 flex flex-col items-center justify-center font-sans">
          <div className="bg-jb-panel border border-jb-border rounded-lg p-6 max-w-lg shadow-2xl">
            <h2 className="text-[15px] font-semibold text-jb-red mb-2">
              {isChunkError ? 'Application Update Detected' : 'Component Error'}
            </h2>
            <p className="text-[12px] text-jb-textDim mb-4">
              {isChunkError
                ? 'A new version of JetIDE was compiled while this window was open. Please reload to load the latest code.'
                : this.state.error?.message || 'An unexpected error occurred in this view.'}
            </p>
            <button
              onClick={() => {
                if (isChunkError) {
                  window.location.reload();
                } else {
                  this.setState({ hasError: false, error: null });
                }
              }}
              className="px-4 py-1.5 bg-jb-blue hover:bg-blue-600 text-white rounded text-[12px] font-medium"
            >
              {isChunkError ? 'Reload App' : 'Try Again'}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
