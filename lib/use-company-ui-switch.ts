"use client";

/**
 * BOUNDARY (shared UI switch). Inputs: a presentation marker such as "ui-settings-v2:on" (optionally a required feature marker) and the
 * current company's confirmed server settings. Output: true when the screen should use the new design.
 * New design is the DEFAULT: a "ui-<screen>-v2:on" marker is ON unless the company has opted out with "ui-v2:off" (every screen) or
 * "ui-<screen>-v2:off" (that screen). Any other marker (feature switches such as "reports:on") still needs the marker to be present.
 * Unconfirmed, local-only or other-company settings still resolve to OFF (old design) so nothing is decided on unconfirmed data.
 * Must not change: the confirmation guards, the marker text stored in companies' settings, or the requiredFeature rule.
 */
import { useConfirmedCompanyNavigation, useOrgSettings } from "@/lib/org-settings";
import { useUser } from "@/lib/use-user";

export const UI_V2_OPT_OUT_ALL = "ui-v2:off";

const SCREEN_MARKER = /^ui-.+-v2:on$/;

/** Pure: whether the new design applies for this marker given the company's confirmed marker list. */
export function uiSwitchResolves(marker: string, hiddenNav: readonly string[]): boolean {
  if (!SCREEN_MARKER.test(marker)) return hiddenNav.includes(marker);
  if (hiddenNav.includes(UI_V2_OPT_OUT_ALL) || hiddenNav.includes(marker.replace(/:on$/, ":off"))) return false;
  return true;
}

export function useCompanyUiSwitch(marker: string, requiredFeature?: string) {
  const navigation = useConfirmedCompanyNavigation();
  const settings = useOrgSettings();
  const { profile, user } = useUser();

  return Boolean(
    settings.loaded &&
    !settings.localOnly &&
    navigation &&
    navigation.organizationId === profile?.organization_id &&
    navigation.userId === user?.id &&
    uiSwitchResolves(marker, navigation.hiddenNav) &&
    (!requiredFeature || (
      navigation.hiddenNav.includes(requiredFeature) &&
      settings.hiddenNav.includes(requiredFeature)
    ))
  );
}
