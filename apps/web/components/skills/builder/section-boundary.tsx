"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Notice } from "../../ui/console";

/**
 * One builder section's failure stays in that section (KOBE-982): its tab shows what happened and
 * Try again, while the other sections and the conversation keep working.
 */
export class SectionBoundary extends Component<
  { readonly label: string; readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`Skill builder: the ${this.props.label} section failed`, error, info);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <Notice
        tone="error"
        className="mt-2"
        actions={
          <Button size="sm" onClick={() => this.setState({ failed: false })}>
            Try again
          </Button>
        }
      >
        <p>
          The {this.props.label} section could not be shown. The other sections still work; reload
          the page if it keeps failing.
        </p>
      </Notice>
    );
  }
}
