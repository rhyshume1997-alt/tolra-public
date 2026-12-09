// Recipient restriction on a scratch/acceptance deployment, whatever its Vercel environment. Proves: any non-empty EMAIL_RECIPIENT_DOMAINS (exact
// addresses) restricts, a preview with no list refuses everyone, production with no list is unrestricted, and each provider refuses a recipient
// outside the list even when called directly (no checkInput).
vi.mock("server-only", () => ({}));
import { describe, expect, it, vi } from "vitest";

import { onRecipientAllowlist, recipientsRestricted, refusedRecipients } from "@/lib/email/recipient-policy";
import { microsoftProvider } from "@/lib/email/providers/microsoft";
import { resendProvider } from "@/lib/email/providers/resend";

const LIST = "rhyshume1997@gmail.com,rhyshume@tolra267.onmicrosoft.com";
describe("recipient policy", () => {
  it("exact addresses only: not the domain, case-insensitive", () => {
    expect(onRecipientAllowlist("rhyshume1997@gmail.com", LIST)).toBe(true);
    expect(onRecipientAllowlist("RHYSHUME@tolra267.onmicrosoft.com", LIST)).toBe(true);
    expect(onRecipientAllowlist("someone@gmail.com", LIST)).toBe(false);
    expect(onRecipientAllowlist("x@tolra267.onmicrosoft.com", LIST)).toBe(false);
  });
  it("restricts when the list is set (any deployment type) or on a preview; production without a list is unrestricted", () => {
    expect(recipientsRestricted({ EMAIL_RECIPIENT_DOMAINS: LIST, VERCEL_ENV: "production" })).toBe(true);
    expect(recipientsRestricted({ EMAIL_RECIPIENT_DOMAINS: LIST })).toBe(true);
    expect(recipientsRestricted({ VERCEL_ENV: "preview" })).toBe(true);
    expect(refusedRecipients(["a@b.test"], { VERCEL_ENV: "preview" })).toEqual(["a@b.test"]);
    expect(recipientsRestricted({ VERCEL_ENV: "production" })).toBe(false);
    expect(recipientsRestricted({ EMAIL_RECIPIENT_DOMAINS: " , " })).toBe(false);
    expect(refusedRecipients(["a@b.test"], { VERCEL_ENV: "production" })).toEqual([]);
  });
  it("each provider refuses a recipient outside the list, with no network call", async () => {
    vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", LIST);
    vi.stubEnv("VERCEL_ENV", "production");
    const fetchSpy = vi.fn();
    const mail = { to: ["stranger@example.com"], cc: [], subject: "s", text: "t", attachments: [] };
    expect(await microsoftProvider("tok", fetchSpy as never).send(mail)).toMatchObject({ outcome: "failed", detail: "recipient_refused" });
    expect(await resendProvider("re_x", "A <a@b.test>").send(mail)).toMatchObject({ outcome: "failed", detail: "recipient_refused" });
    expect(await microsoftProvider("tok", fetchSpy as never).send({ ...mail, to: ["rhyshume1997@gmail.com"], cc: ["stranger@example.com"] })).toMatchObject({ outcome: "failed" });
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});

describe("the switch value is an ALLOW list (acceptance 13:38 lesson)", () => {
  const env = { EMAIL_RECIPIENT_DOMAINS: "outbound-off.invalid" };
  it("refuses any other domain and permits the configured one", () => {
    expect(refusedRecipients(["zz-test@blocked.invalid"], env)).toEqual(["zz-test@blocked.invalid"]);
    expect(refusedRecipients(["someone@gmail.com"], env)).toEqual(["someone@gmail.com"]);
    expect(refusedRecipients(["zz-test@outbound-off.invalid"], env)).toEqual([]); // on the list, so allowed: this is why the 13:38 test sent
  });
});
