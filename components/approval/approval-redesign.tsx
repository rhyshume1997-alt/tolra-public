/**
 * BOUNDARY (Needs Approval): how the page is laid out. Receives existing draft cards, status and confirmation dialogs from the route.
 * Inputs: how many drafts are drawn, whether nothing is up yet (loading) or what is up is from the last visit (updating), and the error.
 * Outputs: the title, the guidance, one of loading, empty or the queue, then what the route puts below it; `retry` on the click.
 * Must not change: the number waiting is only said from a fresh list, never from the last visit's.
 */
import type { ReactNode } from "react";

import { ColumnToggle } from "@/components/column-toggle";
import { APPROVAL_GUIDANCE } from "@/lib/approval-guidance";
import { Callout, EmptyState, FailedState, LoadingState, PageHeader, premiumTokens } from "@/components/ui/premium";

import { A_SCREENFUL, HeldRoom } from "@/components/ui/held-room";

import styles from "./approval-redesign.module.css";

interface Props {
  draftCount: number;
  loading: boolean;
  updating: boolean;
  error: string | null;
  noProvider: string | null;
  retry: () => void;
  renderDrafts: () => ReactNode;
  belowQueue: ReactNode;
}

export function ApprovalRedesign({ draftCount, loading, updating, error, noProvider, retry, renderDrafts, belowQueue }: Props) {
  return (
    <div className={`${premiumTokens} ${styles.screen}`} data-testid="approval-v2">
      <PageHeader
        title="Needs Approval"
        description="Emails Tolra has drafted wait here for you to check before they go to customers."
        actions={<ColumnToggle tableKey="approvals" />}
      />
      <Callout tone="info">
        {APPROVAL_GUIDANCE}
        {!updating && !loading && !error && draftCount > 0 && ` ${draftCount} draft${draftCount === 1 ? "" : "s"} waiting.`}
      </Callout>
      {noProvider && <Callout tone="warn" role="status" data-testid="approval-no-provider">{noProvider}</Callout>}
      {error && <FailedState title="Couldn’t load Needs Approval" detail={error} onRetry={retry} retryLabel="Retry" headingLevel={2} />}
      {/* The queue is usually longer than the screen: its room is kept while it is read, so what is under it doesn't come up and go again. */}
      <HeldRoom place="approval-queue" waiting={loading} failed={error !== null} usual={A_SCREENFUL} className="min-w-0">
        {loading ? <LoadingState label="Loading approval drafts" /> : !error && draftCount === 0 ? (
          <EmptyState title="Nothing waiting" detail="No drafted emails are waiting for approval." headingLevel={2} />
        ) : (
          <section className={styles.queue} aria-label="Drafts waiting for approval">{renderDrafts()}</section>
        )}
      </HeldRoom>
      {belowQueue}
    </div>
  );
}
