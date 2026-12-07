/**
 * /inbox: thin page. Renders only the Inbox component, which handles the role refusal (admin and office), the company switch
 * (inbox-flow:on, off by default) and all reading and sorting. Must not change: no data access or logic belongs in this file.
 */
import { InboxPage } from "@/components/integrations/inbox-page";

export default function InboxRoute() {
  return <InboxPage />;
}
