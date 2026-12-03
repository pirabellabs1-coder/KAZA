"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, CreditCard, Loader2, Lock, ShieldCheck, Smartphone, XCircle } from "lucide-react";

import { KaaboMark } from "@/components/brand/kaabo-logo";
import { CountryFlag } from "@/components/shared/country-flag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { checkPaymentStatus } from "@/actions/payments";
import { FEEXPAY_COUNTRIES, getCountry } from "@/lib/payments/feexpay-countries";
import type { MomoCheckoutFields, PaymentProvider } from "@/lib/payments/types";
import { cn, formatPrice } from "@/lib/utils";

import { OperatorLogo } from "./operator-logo";

// =============================================================================
// Kaabo Pay — panneau de paiement (Mobile Money on-page, carte en option)
// =============================================================================
// Brique réutilisée par tous les tunnels d'encaissement (recharge du solde,
// loyer, abonnement, mise en avant, frais partagés, acompte de vente).
//
//  1) Pays (drapeaux) → opérateur (logos) → numéro.
//  2) `initiate` déclenche la demande FeexPay → paymentId.
//  3) Le client valide sur son téléphone ; on vérifie le statut côté serveur
//     toutes les 4 s (environ 3 min). Le succès n'est affiché qu'après
//     confirmation du prestataire.
//  Carte bancaire (si `initiateCard` est fourni) : redirection vers la page
//  sécurisée FeexPay, retour sur /paiement/retour.
// =============================================================================

const POLL_INTERVAL_MS = 4000;
const POLL_MAX_ATTEMPTS = 45;

export interface MomoInitiateResult {
  success: boolean;
  paymentId?: string;
  reference?: string;
  error?: string;
}

export interface CardInitiateResult {
  success: boolean;
  checkoutUrl?: string;
  error?: string;
}

export interface MomoPaymentPanelProps {
  /** Montant à payer (affichage). */
  amount: number;
  /** Déclenche l'initiation côté serveur avec les champs Mobile Money. */
  initiate: (momo: MomoCheckoutFields) => Promise<MomoInitiateResult>;
  /** Paiement par carte (optionnel) : renvoie l'adresse de la page sécurisée. */
  initiateCard?: () => Promise<CardInitiateResult>;
  /** Appelé lorsque le paiement est confirmé. */
  onSuccess: () => void;
  provider?: PaymentProvider;
  /** Libellé du bouton (défaut « Payer … »). */
  submitLabel?: string;
  /** Objet du paiement, affiché sous le montant. */
  label?: string;
  /** Pays par défaut (code ISO-2, défaut "BJ"). */
  defaultCountry?: string;
  disabled?: boolean;
}

type Phase = "form" | "awaiting" | "failed";
type Method = "momo" | "card";

export function MomoPaymentPanel({
  amount,
  initiate,
  initiateCard,
  onSuccess,
  provider = "feexpay",
  submitLabel,
  label,
  defaultCountry = "BJ",
  disabled = false,
}: MomoPaymentPanelProps) {
  const [method, setMethod] = useState<Method>("momo");
  const [countryCode, setCountryCode] = useState(defaultCountry);
  const country = getCountry(countryCode) ?? FEEXPAY_COUNTRIES[0];
  const [network, setNetwork] = useState(country.networks[0]?.reseau ?? "");
  const [phone, setPhone] = useState("");
  const [phase, setPhase] = useState<Phase>("form");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const paymentIdRef = useRef<string | null>(null);
  const attemptsRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectedNetwork = country.networks.find((n) => n.reseau === network);

  const handleCountryChange = useCallback((code: string) => {
    setCountryCode(code);
    setNetwork(getCountry(code)?.networks[0]?.reseau ?? "");
    setError(null);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimer(), [clearTimer]);

  const startPolling = useCallback(() => {
    async function poll() {
      const paymentId = paymentIdRef.current;
      if (!paymentId) return;
      attemptsRef.current += 1;
      try {
        const res = await checkPaymentStatus(paymentId, provider);
        if (res.status === "succeeded") {
          clearTimer();
          onSuccess();
          return;
        }
        if (res.status === "failed") {
          clearTimer();
          setError("Le paiement a été refusé ou annulé. Vérifiez votre solde Mobile Money puis réessayez.");
          setPhase("failed");
          return;
        }
      } catch {
        // Erreur passagère : on continue de vérifier.
      }
      if (attemptsRef.current >= POLL_MAX_ATTEMPTS) {
        clearTimer();
        setError(
          "Pas de confirmation après 3 minutes. Si vous avez validé sur votre téléphone, le paiement sera pris en compte dès que l'opérateur le confirme.",
        );
        setPhase("failed");
        return;
      }
      timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
    }
    timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
  }, [provider, onSuccess, clearTimer]);

  async function handlePay() {
    setError(null);
    if (method === "card") {
      if (!initiateCard) return;
      setSubmitting(true);
      try {
        const res = await initiateCard();
        if (!res.success || !res.checkoutUrl) {
          setError(res.error ?? "Impossible d'ouvrir le paiement par carte.");
          setSubmitting(false);
          return;
        }
        window.location.assign(res.checkoutUrl);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Une erreur est survenue.");
        setSubmitting(false);
      }
      return;
    }

    const digits = phone.replace(/\D/g, "");
    if (digits.length < Math.min(8, country.localLength)) {
      setError(`Saisissez votre numéro ${selectedNetwork?.label ?? "Mobile Money"} (${country.localLength} chiffres).`);
      return;
    }
    if (!network) {
      setError("Choisissez votre opérateur.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await initiate({ network, phone: phone.trim(), countryCode });
      if (!result.success) {
        setError(result.error ?? "Impossible d'initier le paiement.");
        setSubmitting(false);
        return;
      }
      if (!result.paymentId) {
        setSubmitting(false);
        onSuccess();
        return;
      }
      paymentIdRef.current = result.paymentId;
      attemptsRef.current = 0;
      setPhase("awaiting");
      setSubmitting(false);
      startPolling();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Une erreur est survenue.");
      setSubmitting(false);
    }
  }

  function handleRetry() {
    clearTimer();
    paymentIdRef.current = null;
    attemptsRef.current = 0;
    setError(null);
    setPhase("form");
  }

  const header = (
    <div className="flex items-center justify-between gap-3 rounded-t-2xl bg-gradient-to-br from-kaza-navy to-[#0E2A40] px-5 py-4 text-white">
      <div className="flex items-center gap-2.5">
        <KaaboMark variant="white" className="size-8" />
        <div className="leading-tight">
          <p className="font-heading text-base font-bold">Kaabo Pay</p>
          <p className="text-[11px] text-white/70">Paiement sécurisé</p>
        </div>
      </div>
      <div className="text-right leading-tight">
        <p className="font-heading text-xl font-bold tabular-nums">{formatPrice(amount)}</p>
        {label && <p className="max-w-[12rem] truncate text-[11px] text-white/70">{label}</p>}
      </div>
    </div>
  );

  // --- Attente de validation sur le téléphone ---------------------------------
  if (phase === "awaiting") {
    return (
      <div className="overflow-hidden rounded-2xl border bg-white shadow-sm">
        {header}
        <div className="flex flex-col items-center gap-4 p-6 text-center" role="status" aria-live="polite">
          <div className="relative">
            {selectedNetwork ? (
              <OperatorLogo brand={selectedNetwork.brand} className="size-14" />
            ) : (
              <Smartphone className="size-12 text-kaza-blue" />
            )}
            <Loader2 className="absolute -right-2 -top-2 size-5 animate-spin text-kaza-green" aria-hidden />
          </div>
          <div className="space-y-1">
            <p className="font-heading font-semibold text-foreground">Validez le paiement sur votre téléphone</p>
            <p className="text-sm text-muted-foreground">
              Une demande de <strong>{formatPrice(amount)}</strong> a été envoyée au{" "}
              <strong>
                +{country.dialCode} {phone}
              </strong>
              . Saisissez votre code {selectedNetwork?.label ?? "Mobile Money"} pour confirmer.
            </p>
          </div>
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" aria-hidden /> En attente de la confirmation de l&apos;opérateur…
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={handleRetry} className="text-muted-foreground">
            Annuler
          </Button>
        </div>
      </div>
    );
  }

  // --- Échec ----------------------------------------------------------------
  if (phase === "failed") {
    return (
      <div className="overflow-hidden rounded-2xl border bg-white shadow-sm">
        {header}
        <div className="flex flex-col items-center gap-4 p-6 text-center" role="alert">
          <XCircle className="size-10 text-destructive" aria-hidden />
          <p className="text-sm text-foreground">{error}</p>
          <Button type="button" onClick={handleRetry} variant="outline">
            Réessayer
          </Button>
        </div>
      </div>
    );
  }

  // --- Formulaire -------------------------------------------------------------
  return (
    <div className="overflow-hidden rounded-2xl border bg-white shadow-sm">
      {header}
      <div className="space-y-5 p-5">
        {initiateCard && (
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="tablist" aria-label="Moyen de paiement">
            {(
              [
                { value: "momo", label: "Mobile Money", Icon: Smartphone },
                { value: "card", label: "Carte bancaire", Icon: CreditCard },
              ] as const
            ).map(({ value, label: l, Icon }) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={method === value}
                onClick={() => {
                  setMethod(value);
                  setError(null);
                }}
                className={cn(
                  "flex items-center justify-center gap-2 whitespace-nowrap rounded-lg px-2 py-2 text-xs font-semibold transition-colors sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kaza-blue",
                  method === value ? "bg-white text-kaza-navy shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-4" aria-hidden />
                {l}
              </button>
            ))}
          </div>
        )}

        {method === "momo" ? (
          <>
            {/* Pays */}
            <div className="space-y-1.5">
              <Label htmlFor="momo-country" className="text-sm font-semibold">
                Pays
              </Label>
              <Select value={countryCode} onValueChange={handleCountryChange}>
                <SelectTrigger id="momo-country" className="h-11 w-full">
                  <SelectValue>
                    <span className="flex items-center gap-2">
                      <CountryFlag code={country.code} className="h-4 w-6" />
                      {country.name}
                      <span className="text-muted-foreground">+{country.dialCode}</span>
                    </span>
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {FEEXPAY_COUNTRIES.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      <span className="flex items-center gap-2">
                        <CountryFlag code={c.code} className="h-4 w-6" />
                        {c.name}
                        <span className="text-muted-foreground">+{c.dialCode}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Opérateur */}
            <fieldset>
              <legend className="mb-2 text-sm font-semibold text-foreground">Opérateur</legend>
              <div className="grid grid-cols-3 gap-2">
                {country.networks.map((n) => {
                  const active = network === n.reseau;
                  return (
                    <button
                      key={n.reseau}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setNetwork(n.reseau);
                        setError(null);
                      }}
                      className={cn(
                        "relative flex flex-col items-center gap-1.5 rounded-xl border-2 px-1.5 py-2.5 text-center text-xs font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kaza-blue sm:text-sm",
                        active ? "border-kaza-blue bg-kaza-blue/5 shadow-sm" : "border-border hover:border-kaza-blue/40",
                      )}
                    >
                      <OperatorLogo brand={n.brand} />
                      <span className="leading-tight text-foreground">{n.label}</span>
                      {active && (
                        <CheckCircle2 className="absolute right-1.5 top-1.5 size-4 text-kaza-blue" aria-hidden />
                      )}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {/* Numéro */}
            <div className="space-y-1.5">
              <Label htmlFor="momo-phone" className="text-sm font-semibold">
                Numéro {selectedNetwork?.label ?? "Mobile Money"}
              </Label>
              <div className="flex items-stretch overflow-hidden rounded-md border focus-within:ring-2 focus-within:ring-kaza-blue">
                <span className="inline-flex items-center gap-1.5 border-r bg-muted px-3 text-sm text-muted-foreground">
                  <CountryFlag code={country.code} className="h-3.5 w-5" />+{country.dialCode}
                </span>
                <Input
                  id="momo-phone"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setError(null);
                  }}
                  placeholder={country.example}
                  className="flex-1 border-0 focus-visible:ring-0"
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {country.localLength} chiffres. Vous recevrez une demande de paiement à valider sur ce téléphone.
              </p>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-3 rounded-xl border bg-muted/30 p-4">
            <OperatorLogo brand="card" />
            <p className="text-sm text-muted-foreground">
              Visa ou Mastercard. Vous serez redirigé vers la page sécurisée de notre prestataire FeexPay, puis
              ramené sur Kaabo.
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <Button
          type="button"
          size="lg"
          onClick={handlePay}
          disabled={submitting || disabled}
          className="w-full bg-kaza-navy text-white hover:bg-kaza-navy/90"
        >
          {submitting ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {method === "card" ? "Ouverture de la page sécurisée…" : "Envoi de la demande…"}
            </>
          ) : (
            <>
              <Lock className="size-4" aria-hidden />
              {submitLabel ?? `Payer ${formatPrice(amount)}`}
            </>
          )}
        </Button>

        <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 text-kaza-green" aria-hidden />
          Paiement traité par FeexPay. Kaabo ne voit jamais votre code secret.
        </p>
      </div>
    </div>
  );
}
