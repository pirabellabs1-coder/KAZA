"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Loader2, MailCheck } from "lucide-react";

import {
  requestPasswordResetCode,
  verifyPasswordResetCode,
} from "@/actions/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// =============================================================================
// Kaabo — Mot de passe oublié (code à 6 chiffres envoyé par email)
// Étape 1 : l'utilisateur saisit son email → requestPasswordResetCode.
// Étape 2 : il saisit le code reçu + son nouveau mot de passe →
//           verifyPasswordResetCode (mot de passe changé côté Cognito puis
//           connexion immédiate).
// =============================================================================

export function ForgotPasswordForm() {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function onRequest(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!EMAIL_RE.test(email.trim())) {
      setError("Veuillez entrer une adresse email valide.");
      return;
    }
    startTransition(async () => {
      const res = await requestPasswordResetCode(email.trim());
      if (res.error) {
        setError(res.error);
        return;
      }
      // Anti-énumération : même écran qu'un compte existe ou non.
      setStep("code");
    });
  }

  function onVerify(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) {
      setError("Entrez le code à 6 chiffres reçu par email.");
      return;
    }
    if (password.length < 8) {
      setError("Le mot de passe doit contenir au moins 8 caractères.");
      return;
    }
    if (password !== confirm) {
      setError("Les mots de passe ne correspondent pas.");
      return;
    }
    startTransition(async () => {
      const res = await verifyPasswordResetCode(
        email.trim(),
        code.replace(/\s/g, ""),
        password,
      );
      if (res.error) {
        setError(res.error);
        return;
      }
      router.push(res.redirectTo ?? "/login");
      router.refresh();
    });
  }

  const errorBox = error && (
    <div
      role="alert"
      className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
    >
      {error}
    </div>
  );

  if (step === "code") {
    return (
      <form onSubmit={onVerify} className="space-y-4">
        <div className="flex items-start gap-3 rounded-lg border border-kaza-blue/20 bg-kaza-blue/5 p-4">
          <MailCheck className="mt-0.5 size-6 shrink-0 text-kaza-blue" aria-hidden />
          <p className="text-sm text-muted-foreground">
            Si un compte existe pour{" "}
            <span className="font-medium text-kaza-navy">{email}</span>, un code
            à 6 chiffres vient d&apos;être envoyé. Il expire dans 10 minutes.
          </p>
        </div>

        {errorBox}

        <div className="space-y-2">
          <Label htmlFor="code">Code reçu par email</Label>
          <Input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="password">Nouveau mot de passe</Label>
          <div className="relative">
            <Input
              id="password"
              type={show ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Au moins 8 caractères"
              autoComplete="new-password"
              required
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              aria-label={show ? "Masquer le mot de passe" : "Afficher le mot de passe"}
            >
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirm">Confirmer le mot de passe</Label>
          <Input
            id="confirm"
            type={show ? "text" : "password"}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Retapez le mot de passe"
            autoComplete="new-password"
            required
          />
        </div>

        <Button type="submit" className="w-full" size="lg" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              Vérification...
            </>
          ) : (
            "Changer mon mot de passe"
          )}
        </Button>

        <p className="text-center text-sm text-muted-foreground">
          Rien reçu ? Vérifiez vos spams, ou{" "}
          <button
            type="button"
            onClick={() => {
              setStep("email");
              setCode("");
              setError(null);
            }}
            className="font-medium text-kaza-blue hover:underline"
          >
            demandez un nouveau code
          </button>
          .
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={onRequest} className="space-y-4">
      {errorBox}

      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          type="email"
          placeholder="votre@email.com"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>

      <Button type="submit" className="w-full" size="lg" disabled={isPending}>
        {isPending ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            Envoi du code...
          </>
        ) : (
          "Recevoir un code de réinitialisation"
        )}
      </Button>
    </form>
  );
}
