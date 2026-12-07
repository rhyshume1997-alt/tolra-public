"use client";

/**
 * /customers/complaints: thin page. Renders only the complaints view, which handles the role refusal (admin and office), the company switch
 * complaints:on (off by default) and all reading and writing. ?email=<inbox e-mail id> opens "New complaint from this email" for that e-mail.
 * Must not change: no data access or logic belongs in this file.
 */
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

import { ComplaintsView } from "@/components/complaints/complaints-view";

function WithEmail() {
  return <ComplaintsView fromEmailId={useSearchParams().get("email")} />;
}

export default function ComplaintsPage() {
  return (
    <Suspense fallback={null}>
      <WithEmail />
    </Suspense>
  );
}
