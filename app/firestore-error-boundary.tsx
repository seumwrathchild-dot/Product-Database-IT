"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { formatFirestoreErrorMessage } from "../lib/firestore-errors";

type Props = { children: ReactNode };
type State = { hasError: boolean; message: string };

export class FirestoreErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: formatFirestoreErrorMessage(
        error,
        "Something went wrong while loading your workspace.",
      ),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Workspace boundary caught error:", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="signed-out">
          <h1>Product Database (IT)</h1>
          <p className="error-text" role="alert">
            {this.state.message}
          </p>
          <button
            type="button"
            className="button primary"
            onClick={() => {
              this.setState({ hasError: false, message: "" });
              window.location.reload();
            }}
          >
            Reload workspace
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}
