"use client";

import { useEffect, useState } from "react";

import { useCodePrompt } from "@/components/authenticator-code-dialog";
import { XeroOrganisationRedesign } from "@/components/integrations/xero-organisation-redesign";
import { RoleGate } from "@/components/role-gate";
import { postIntegrationWithCode } from "@/lib/integrations/post-with-code";

type Offer = { organisations: Array<{ tenantId: string; name: string }>; csrf: string; expiresAt: number };

/**
 * Admin > Integrations > confirm the Xero organisation. Shown after the admin's own Connect, whether the consent made one organisation or several:
 * only those are listed, none is selected, and nothing connects until the admin picks one and presses the button (with a fresh authenticator code, as for Connect).
 * Connecting never turns transfers on or releases held documents.
 */
export default function XeroOrganisationPage() {
  const { requestCode, codeDialog } = useCodePrompt();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void fetch("/api/integrations/xero/choose", { credentials: "same-origin" })
      .then(async (res) => (res.ok ? ((await res.json()) as Offer) : null))
      .catch(() => null)
      .then((value) => { if (active) { if (value) setOffer(value); else setProblem("There is nothing to choose any more. Click Connect to Xero again."); } });
    return () => { active = false; };
  }, []);

  async function connect() {
    if (!offer || !chosen) return;
    setBusy(true);
    setProblem(null);
    const r = await postIntegrationWithCode("/api/integrations/xero/choose", requestCode, { tenantId: chosen, csrf: offer.csrf });
    setBusy(false);
    if (r.ok) window.location.assign("/admin/integrations?xero=connected");
    else setProblem(r.error);
  }

  return (
    <RoleGate allowed={["admin"]}>
      <XeroOrganisationRedesign
        organizations={offer?.organisations ?? null}
        problem={problem}
        busy={busy}
        chosen={chosen}
        choose={setChosen}
        connect={() => void connect()}
        codeDialog={codeDialog}
      />
    </RoleGate>
  );
}
