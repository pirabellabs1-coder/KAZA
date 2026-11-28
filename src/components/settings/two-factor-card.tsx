"use client";

import { useEffect, useState, useTransition } from "react";
import { ShieldCheck, ShieldX, Loader2, KeyRound } from "lucide-react";

import {
  confirmTotpEnrollment,
  disableTotp,
  getTotpStatus,
  startTotpEnrollment,
} from "@/actions/two-factor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toast } from "@/components/ui/toast-helper";

// =============================================================================
// TwoFactorCard — Authentification à deux facteurs (TOTP) via Cognito.
// Flux réel : QR code → vérification du code à 6 chiffres → actif.
// Désactivation côté serveur. Aucune donnée fictive.
// =============================================================================

type View = "loading" | "off" | "enrolling" | "on";

interface EnrollData {
  qrCode: string; // data URI SVG
  secret: string;
}

export function TwoFactorCard() {
  const [view, setView] = useState<View>("loading");
  const [enroll, setEnroll] = useState<EnrollData | null>(null);
  const [code, setCode] = useState("");
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [isPending, startTransition] = useTransition();

  // État initial : la 2FA est-elle déjà active ?
  useEffect(() => {
    let cancelled = false;
    getTotpStatus()
      .then(({ enabled }) => {
        if (!cancelled) setView(enabled ? "on" : "off");
      })
      .catch(() => {
        if (!cancelled) setView("off");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function startEnroll() {
    startTransition(async () => {
      const res = await startTotpEnrollment();
      if (!res.success || !res.data) {
        toast.error(res.success ? "Impossible de démarrer l'activation." : res.error);
        return;
      }
      setEnroll(res.data);
      setCode("");
      setView("enrolling");
    });
  }

  function verifyEnroll() {
    if (!enroll) return;
    const cleaned = code.replace(/\s/g, "");
    if (!/^\d{6}$/.test(cleaned)) {
      toast.error("Entrez le code à 6 chiffres de votre application.");
      return;
    }
    startTransition(async () => {
      const res = await confirmTotpEnrollment(cleaned);
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      setEnroll(null);
      setCode("");
      setView("on");
      toast.success("Double authentification activée.");
    });
  }

  function cancelEnroll() {
    // Tant que le premier code n'est pas vérifié, la 2FA n'est pas active :
    // il suffit d'abandonner la clé générée.
    setEnroll(null);
    setCode("");
    setView("off");
  }

  function disable2fa() {
    startTransition(async () => {
      const res = await disableTotp(disablePassword, disableCode);
      setDisablePassword("");
      setDisableCode("");
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      setView("off");
      toast.success("Double authentification désactivée.");
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-kaza-navy" />
          Authentification à 2 facteurs (2FA)
          {view === "on" && (
            <Badge className="bg-kaza-green text-white hover:bg-kaza-green/90">
              Activée
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Protégez votre compte avec une application d&apos;authentification
          (Google Authenticator, Authy, Microsoft Authenticator…). Un code à 6
          chiffres vous sera demandé à chaque connexion.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {view === "loading" && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Chargement…
          </div>
        )}

        {view === "off" && (
          <div className="flex flex-col items-start justify-between gap-3 rounded-lg border border-border bg-muted/30 p-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium">Statut : désactivée</p>
              <p className="text-xs text-muted-foreground">
                Activez la 2FA pour empêcher tout accès même si votre mot de
                passe est compromis.
              </p>
            </div>
            <Button onClick={startEnroll} disabled={isPending}>
              {isPending ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <ShieldCheck className="mr-2 size-4" />
              )}
              Activer la 2FA
            </Button>
          </div>
        )}

        {view === "enrolling" && enroll && (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-4 rounded-lg border border-border p-4 sm:flex-row sm:items-start">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={enroll.qrCode}
                alt="QR code de configuration 2FA"
                className="size-44 shrink-0 rounded bg-white p-1"
              />
              <div className="space-y-2 text-sm">
                <p className="font-medium">1. Scannez ce QR code</p>
                <p className="text-muted-foreground">
                  Avec votre application d&apos;authentification. Vous pouvez
                  aussi saisir la clé manuellement :
                </p>
                <code className="block break-all rounded bg-muted px-2 py-1 text-xs">
                  {enroll.secret}
                </code>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="totp-code">
                2. Entrez le code à 6 chiffres affiché
              </Label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="totp-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  value={code}
                  onChange={(e) =>
                    setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  className="w-32 text-center font-mono text-lg tracking-widest"
                />
                <Button onClick={verifyEnroll} disabled={isPending}>
                  {isPending ? (
                    <Loader2 className="mr-2 size-4 animate-spin" />
                  ) : (
                    <KeyRound className="mr-2 size-4" />
                  )}
                  Vérifier & activer
                </Button>
                <Button
                  variant="ghost"
                  onClick={cancelEnroll}
                  disabled={isPending}
                >
                  Annuler
                </Button>
              </div>
            </div>
          </div>
        )}

        {view === "on" && (
          <>
            <Alert>
              <ShieldCheck />
              <AlertTitle>Votre compte est protégé par la 2FA</AlertTitle>
              <AlertDescription>
                Un code de votre application d&apos;authentification vous sera
                demandé à chaque connexion. Conservez précieusement votre
                appareil — sans lui, vous devrez contacter le support pour
                réinitialiser l&apos;accès.
              </AlertDescription>
            </Alert>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="disable-2fa-password">Mot de passe actuel</Label>
                <Input
                  id="disable-2fa-password"
                  type="password"
                  autoComplete="current-password"
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="disable-2fa-code">Code de l&apos;application</Label>
                <Input
                  id="disable-2fa-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  value={disableCode}
                  onChange={(e) =>
                    setDisableCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                />
              </div>
            </div>
            <Button
              variant="outline"
              onClick={disable2fa}
              disabled={isPending || !disablePassword || disableCode.length !== 6}
              className="text-rose-600 hover:text-rose-700"
            >
              {isPending ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <ShieldX className="mr-2 size-4" />
              )}
              Désactiver la 2FA
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
