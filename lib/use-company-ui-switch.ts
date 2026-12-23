"use client";

/**
 * BOUNDARY (module 7, shared UI).
 * Inputs: a company marker (either a UI v2 presentation marker `ui-<screen>-v2:on` or a feature switch such as `inbox-flow:on`),
 * plus an optional `requiredFeature` (e.g. `reports:on` for Reports, `iso-templates:on` for ISO).
 * Outputs: boolean whether the switch is active for the current user and company.
 * Rules (must not change):
 * - UI v2 presentation markers (`/^ui-[a-z-]+-v2:on$/`) are ALWAYS ON for every company (existing and new, with zero old-look flash while
 *   settings load or when no settings row exists). The old opt-out markers `ui-v2:off` and `ui-<screen>-v2:off` are no longer read.
 * - Any `requiredFeature` (e.g. `reports:on`, `iso-templates:on`) still requires confirmed server settings containing that feature marker.
 * - Every non-UI feature switch (`inbox-flow:on`, `goods-in:on`, `complaints:on`, `supplier-bills:on`, `supplier-quotes:on`,
 *   `material-certs:on`, `book-from-costing:on`, `pricing-costs:on`, etc.) remains strictly OFF unless confirmed ON in server settings.
 */
import { useConfirmedCompanyNavigation, useOrgSettings } from "@/lib/org-settings";
import { useUser } from "@/lib/use-user";

/** Whole-company opt-out marker in organization_settings.hidden_nav to restore the legacy UI. */
export const UI_V2_OPT_OUT_MARKER = "ui-v2:off";
const UI_V2_MARKER_RE = /^ui-[a-z-]+-v2:on$/;

export function isUiV2Marker(marker: string): boolean {
  return UI_V2_MARKER_RE.test(marker);
}

export function uiV2OffMarker(marker: string): string {
  return marker.endsWith(":on") ? `${marker.slice(0, -3)}:off` : `${marker}:off`;
}

export function useCompanyUiSwitch(marker: string, requiredFeature?: string) {
  const navigation = useConfirmedCompanyNavigation();
  const settings = useOrgSettings();
  const { profile, user } = useUser();

  const confirmed = Boolean(
    settings.loaded &&
    !settings.localOnly &&
    navigation &&
    navigation.organizationId === profile?.organization_id &&
    navigation.userId === user?.id
  );

  if (requiredFeature) {
    const featureOn = Boolean(
      confirmed &&
      navigation?.hiddenNav.includes(requiredFeature) &&
      settings.hiddenNav.includes(requiredFeature)
    );
    if (!featureOn) return false;
  }

  // The new design (every ui-<screen>-v2:on presentation marker) is ALWAYS on for every company (Rhys's decision). The old opt-out markers
  // ui-v2:off and ui-<screen>-v2:off are no longer read, so a company that still carries one sees the new design too.
  if (isUiV2Marker(marker)) return true;

  return Boolean(confirmed && navigation?.hiddenNav.includes(marker));
}
