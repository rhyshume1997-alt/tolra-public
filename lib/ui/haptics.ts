/**
 * BOUNDARY (module 7, Shared UI): public re-export of the self-contained mobile haptics helper.
 * Inputs/Outputs: HapticStyle, triggerHaptic, resetHapticHelperForTests from components/ui/premium/haptics.ts.
 * Must not change: keeps components/ui/premium free of external imports while giving shared UI one canonical implementation.
 */
export { resetHapticHelperForTests, triggerHaptic, type HapticStyle } from "@/components/ui/premium/haptics";
