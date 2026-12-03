"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Loader2 } from "lucide-react";

import { completeGoogleSignup } from "@/actions/google-signup";
import { cn } from "@/lib/utils";

import { ROLE_LIST } from "../../signup/roles";

export function ChooseRoleForm({ firstName }: { firstName: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function choose(role: string) {
    setError(null);
    setChosen(role);
    startTransition(async () => {
      const res = await completeGoogleSignup(role);
      if (!res.success) {
        setError(res.error);
        setChosen(null);
        return;
      }
      router.push(res.redirectTo);
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="font-heading text-2xl font-bold tracking-tight text-kaza-navy sm:text-3xl">
          {firstName ? `Bienvenue ${firstName} !` : "Bienvenue !"}
        </h1>
        <p className="text-sm text-muted-foreground">
          Dernière étape : dites-nous qui vous êtes. Votre espace s&apos;adapte à votre profil.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="grid min-w-0 gap-3">
        {ROLE_LIST.map((r) => {
          const Icon = r.icon;
          const loading = isPending && chosen === r.value;
          return (
            <button
              key={r.value}
              type="button"
              disabled={isPending}
              onClick={() => choose(r.value)}
              className={cn(
                "group flex w-full min-w-0 items-center gap-3 rounded-2xl border-2 border-border bg-white p-3 text-left transition-all hover:shadow-md disabled:opacity-60 sm:gap-4 sm:p-4",
                r.hoverBorder,
              )}
            >
              <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl sm:size-12", r.softBg, r.iconText)}>
                <Icon className="size-6" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-heading text-base font-semibold text-kaza-navy">{r.label}</p>
                <p className="hidden text-sm text-muted-foreground sm:line-clamp-2 sm:block">{r.tagline}</p>
              </div>
              {loading ? (
                <Loader2 className="size-5 shrink-0 animate-spin text-muted-foreground" />
              ) : (
                <ChevronRight className={cn("size-5 shrink-0 text-muted-foreground", r.iconText)} />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
