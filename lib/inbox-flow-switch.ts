/**
 * The company switch for the inbox side of "email to invoice" (plan v2, Rhys's answer B: one switch, `inbox-flow:on`, tried on Tolra
 * Test Workshop first). OFF by default: a company has it only when its hidden-nav markers hold it (set by a platform rollout, never by
 * this code). Track D's acceptance and remittance suggestions show only when it is on.
 * Must not change: the marker text (other tracks read the same switch); nothing here turns it on.
 */
export const INBOX_FLOW_SWITCH = "inbox-flow:on";
