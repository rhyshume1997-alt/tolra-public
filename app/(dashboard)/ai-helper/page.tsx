"use client";

/** Live AI route: the new view is the only view; AI availability and roles are resolved by the existing feature checks. */
import { AiHelperRedesign } from "@/components/ai-helper/ai-helper-redesign";
import { RoleGate } from "@/components/role-gate";

export default function AiHelperPage() {
  return (
    <RoleGate allowed={["admin", "office"]}>
      <AiHelperRedesign />
    </RoleGate>
  );
}
