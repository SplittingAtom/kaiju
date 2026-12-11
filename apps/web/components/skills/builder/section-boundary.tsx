"use client";

import { Component, createRef, type ErrorInfo, type ReactNode } from "react";
import { Button, Notice } from "../../ui/console";

interface SectionBoundaryProps {
  readonly label: string;
  /** The draft shown: another one starts the section afresh. */
  readonly resetKey: string;
  readonly children: ReactNode;
}

/**
 * One builder section's failure stays in that section (KOBE-982): its tab shows what happened and
 * Try again, while the other sections and the conversation keep working. Try again puts the focus
 * on the section (the button is gone); another draft clears the failure.
 */
export class SectionBoundary extends Component<SectionBoundaryProps, { readonly failed: boolean }> {
  override state = { failed: false };
  private readonly section = createRef<HTMLDivElement>();
  private retried = false;

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`Skill builder: the ${this.props.label} section failed`, error, info);
  }

  override componentDidUpdate(prev: SectionBoundaryProps): void {
    if (prev.resetKey !== this.props.resetKey && this.state.failed)
      this.setState({ failed: false });
    if (this.retried && !this.state.failed) {
      this.retried = false;
      this.section.current?.focus();
    }
  }

  private readonly retry = () => {
    this.retried = true;
    this.setState({ failed: false });
  };

  override render(): ReactNode {
    return (
      <div
        ref={this.section}
        tabIndex={-1}
        data-builder-section={this.props.label}
        className="min-w-0 outline-none"
      >
        {this.state.failed ? (
          <Notice
            tone="error"
            className="mt-2"
            actions={
              <Button size="sm" onClick={this.retry}>
                Try again
              </Button>
            }
          >
            <p>
              The {this.props.label} section could not be shown. The other sections still work;
              reload the page if it keeps failing.
            </p>
          </Notice>
        ) : (
          this.props.children
        )}
      </div>
    );
  }
}
