"use client";

/**
 * BOUNDARY (module 7, Shell): for a part the page looks right without, such as the brand's colours in app/(dashboard)/layout.tsx, which can be cut
 * off on the way when the connection drops. Inputs: that part. Outputs: the part, or nothing once it has failed.
 * Must not change: the failure stops here, so the app around it carries on. Never put it round anything a person needs to see or be told about.
 */
import { Component, type ReactNode } from "react";

export class DrawsNothingOnError extends Component<{ children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
