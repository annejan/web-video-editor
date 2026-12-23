import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** The part of the window it guards, e.g. "The timeline". */
  name: string;
  children: ReactNode;
}

/** Keeps a fault in one pane from taking the whole window, and the work in it, away. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`${this.props.name} failed`, error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="pane pane-failed" role="alert">
        <p><strong>{this.props.name} stopped because of a fault.</strong></p>
        <p className="selectable">{error.message}</p>
        <button type="button" className="button" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}
