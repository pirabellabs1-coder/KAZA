"use client";

import { useActionState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";

import { confirmUnsubscribe, type UnsubscribeState } from "./actions";

export function UnsubscribeForm({ u, t }: { u: string; t: string }) {
  const [state, action, pending] = useActionState<UnsubscribeState, FormData>(confirmUnsubscribe, { status: "idle" });

  if (state.status === "done") {
    return (
      <div role="status" className="flex flex-col items-center gap-3 text-center">
        <CheckCircle2 className="size-10 text-kaza-green" aria-hidden />
        <p className="font-semibold text-kaza-navy">Vous ne recevrez plus d&apos;alertes de recherche par e-mail.</p>
        <p className="text-sm text-muted-foreground">
          Vous pouvez les réactiver à tout moment dans vos{" "}
          <Link href="/settings/notifications" className="font-medium text-kaza-blue underline">
            préférences de notification
          </Link>
          .
        </p>
      </div>
    );
  }

  return (
    <form action={action} className="flex flex-col items-center gap-4">
      <input type="hidden" name="u" value={u} />
      <input type="hidden" name="t" value={t} />
      {state.status === "error" && (
        <p role="alert" className="text-sm text-red-700">
          {state.message}
        </p>
      )}
      <Button type="submit" disabled={pending} className="bg-kaza-navy text-white hover:bg-kaza-navy/90">
        {pending && <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />}
        Confirmer la désinscription
      </Button>
    </form>
  );
}
