import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Component, type ReactNode } from "react";

import { ErrorScreen } from "@/components/ErrorScreen";

interface Props {
  children: ReactNode;
}

interface State {
  error: unknown;
  failed: boolean;
}

/**
 * The last line of defense: if anything in what it holds fails to draw, or fails in an effect, the
 * window shows the error screen instead of going blank. The app has one around everything, the
 * providers and the services beside the pages included, and one around the pages, which keeps the
 * services when a page fails; pages have their own boundaries through the router too. The error
 * screen brings its own query client, so it shows even when the app's providers are what failed.
 */
export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { error: undefined, failed: false };

  /** The error screen's own, made when it is first needed. */
  private queryClient: QueryClient | undefined;

  static getDerivedStateFromError(error: unknown): State {
    return { error, failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    this.queryClient ??= new QueryClient();
    return (
      <QueryClientProvider client={this.queryClient}>
        <ErrorScreen error={this.state.error} />
      </QueryClientProvider>
    );
  }
}
