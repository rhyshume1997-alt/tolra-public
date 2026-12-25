"use client";

/**
 * BOUNDARY (module 1, Sign-in): the frame of the view choice. Inputs: the page. Outputs: the page, with the signed-in person around it.
 * Must not change: closing it onto anything but the dashboard, where the same person carries on, forgets the person and their company
 * (lib/forget-person.ts).
 */
import { useForgetPersonOnClosing } from "@/lib/forget-person";
import { UserProvider } from "@/lib/use-user";

export default function SelectRoleLayout({ children }: { children: React.ReactNode }) {
  useForgetPersonOnClosing("/dashboard");
  return <UserProvider>{children}</UserProvider>;
}
