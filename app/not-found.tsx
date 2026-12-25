"use client";

/**
 * BOUNDARY: what a person sees at an address that has no page, or one they may not open. Inputs: none. Outputs: the message and the way back.
 * Must not change: the words, and that it never says which of the two it is. It is a client component because every page of the app carries this
 * screen: written for the server, its link made every page download the public home page's code as well.
 */
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function NotFoundPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle>Page not found</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-slate-600">We can&apos;t find this page, or you don&apos;t have access to it.</p>
          <Button asChild className="min-h-11 bg-brand text-brand-ink hover:bg-brand-hover">
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
