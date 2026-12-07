/**
 * The sender's own new words in an e-mail reply: what is above the quoted message. Pure.
 * INPUT: an inbound e-mail's stored text. OUTPUT: the text above the first quoted block, with "> " quoted lines dropped.
 * Outlook ("From: …", "-----Original Message-----"), Gmail ("On 3 Dec 2026, at 10:12, Tolra wrote:"), Outlook's "________" divider
 * and "Sent from my iPhone" are cut. Our own quote or invoice e-mail is usually quoted below a reply, so its words ("let us know if
 * you'd like to go ahead", "INV-0001 for £1,200.00") must never be read as the customer's.
 * Must not change: it never adds text, and it only ever returns a prefix of the input (minus quoted lines).
 */
const MAX_TEXT = 20_000;

export function newReplyText(body: string | null | undefined): string {
  const text = (body ?? "").slice(0, MAX_TEXT).replace(/\r\n?/g, "\n");
  const cuts = [
    /^\s*-{2,}\s*(?:Original|Forwarded) Message\s*-{2,}/im,
    /^\s*On\b[^\n]{0,200}\bwrote:\s*$/im,
    /^\s*From:\s.+$/im,
    /^\s*_{8,}\s*$/m,
    /^\s*Sent from my\b/im,
  ];
  let end = text.length;
  for (const cut of cuts) {
    const at = text.search(cut);
    if (at >= 0 && at < end) end = at;
  }
  return text.slice(0, end).split("\n").filter((line) => !/^\s*>/.test(line)).join("\n");
}
