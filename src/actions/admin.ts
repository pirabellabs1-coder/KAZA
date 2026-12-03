"use server";

// =============================================================================
// Kaabo - Admin Actions (Server Actions)
// Wave 8 - Ibrahima Sow
//
// Décisions de modération admin pour le MVP (mode démo) :
//   - suspension utilisateur
//   - approbation / rejet d'annonce
//   - validation / rejet de pièce d'identité
//   - résolution de litige
//
// Chaque action envoie un email transactionnel best-effort via Resend
// (mode DEV-log si pas de clé API). Aucune écriture DB — la persistance
// se fait côté client dans localStorage via `lib/admin-state.ts`.
// =============================================================================

import "server-only";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@/lib/db/types";

import { sendEmail } from "@/lib/notifications/resend";
import { buildEmail } from "@/lib/notifications/email-template";
import { writeAuditLog } from "@/lib/audit/write-log";
import { notifyUser } from "@/lib/notifications/events";
import { awardListingPointsOnce, awardPoints } from "@/lib/points/award";
import { resetAvailability } from "@/lib/listings/freshness";
import { createClient } from "@/lib/db/server";
import { createAdminClient } from "@/lib/db/admin";
import { confirmationReason, getLatestVerifications, requiresModeratorConfirmation } from "@/lib/queries/admin-verifications";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AdminActionResult {
  success: boolean;
  emailSent?: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// HTML helpers (templates inline-styles — compat clients mail)
// ---------------------------------------------------------------------------

const BRAND_NAVY = "#1A3A52";
const BRAND_BLUE = "#1976D2";
const BRAND_GREEN = "#4CAF50";
const BRAND_RED = "#D32F2F";
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://immo-kaabo.com";

function esc(input: unknown): string {
  if (input === null || input === undefined) return "";
  return String(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function layout(bodyHtml: string, preheader?: string): string {
  // Délègue au gabarit email unifié Kaabo. Le `bodyHtml` (titre <h2> + contenu)
  // est inséré tel quel dans la carte.
  return buildEmail({ preheader, rawHtml: bodyHtml });
}

function ctaButton(label: string, href: string, color = BRAND_BLUE): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0;">
    <tr>
      <td style="background-color:${color}; border-radius:6px;">
        <a href="${esc(href)}" style="display:inline-block; padding:12px 24px; color:#ffffff; font-size:14px; font-weight:600; text-decoration:none;">${esc(label)}</a>
      </td>
    </tr>
  </table>`;
}

function reasonBlock(reason: string, accent = BRAND_RED): string {
  return `<div style="background-color:#fef2f2; border-left:4px solid ${accent}; padding:14px 16px; margin:16px 0; border-radius:4px;">
    <p style="margin:0 0 4px; font-size:12px; font-weight:600; text-transform:uppercase; letter-spacing:0.05em; color:${accent};">Motif</p>
    <p style="margin:0; font-size:14px; line-height:1.5; color:#1f2937;">${esc(reason)}</p>
  </div>`;
}

// ---------------------------------------------------------------------------
// Helper d'envoi best-effort — jamais throw.
// ---------------------------------------------------------------------------

async function trySendEmail(
  to: string,
  subject: string,
  html: string,
): Promise<boolean> {
  try {
    const res = await sendEmail(to, subject, html);
    return res.success;
  } catch (err) {
    console.error("[admin] email error:", err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// 1. Suspendre un utilisateur
// ---------------------------------------------------------------------------

export interface SuspendUserInput {
  userId: string;
  userEmail: string;
  userName: string;
  reason: string;
}

export async function suspendUser(
  input: SuspendUserInput,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  const subject = "Votre compte Kaabo a été suspendu";
  const html = layout(
    `<h2 style="margin:0 0 16px; color:${BRAND_NAVY}; font-size:22px;">Suspension de votre compte</h2>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Bonjour ${esc(input.userName)},
    </p>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Nous vous informons que votre compte Kaabo a été temporairement suspendu suite à un manquement
      à nos conditions d'utilisation. Pendant cette période, vous ne pourrez plus vous connecter ni
      utiliser nos services.
    </p>
    ${reasonBlock(input.reason)}
    <p style="margin:16px 0; line-height:1.6; font-size:15px;">
      Si vous pensez qu'il s'agit d'une erreur ou souhaitez contester cette décision, contactez
      notre équipe support pour ouvrir une demande de révision.
    </p>
    ${ctaButton("Contacter le support", `${APP_URL}/contact`)}`,
    "Suspension de votre compte Kaabo",
  );

  const emailSent = await trySendEmail(input.userEmail, subject, html);

  await writeAuditLog({
    action: "USER_SUSPENDED",
    targetType: "USER",
    targetId: input.userId,
    targetLabel: input.userName || input.userEmail,
    reason: input.reason,
  });

  return { success: true, emailSent };
}

// ---------------------------------------------------------------------------
// 2. Approuver une annonce
// ---------------------------------------------------------------------------

export interface ApprovePropertyInput {
  propertyId: string;
  propertyTitle: string;
  ownerEmail: string;
  ownerName: string;
  /**
   * C4 : confirmation explicite du modérateur, exigée côté serveur quand la
   * dernière analyse anti-fraude est « suspecte » ou indisponible.
   */
  confirmSuspect?: boolean;
}

export interface ApprovePropertyResult extends AdminActionResult {
  /** La validation attend la confirmation explicite du modérateur. */
  confirmationRequired?: boolean;
}

/**
 * C4 : état anti-fraude et règle UNIQUE de confirmation (voir
 * src/lib/queries/admin-verifications.ts), partagés par la validation et le
 * réaffichage. Lecture serveur, appelée après assertAdmin.
 */
async function moderationGuardFor(propertyId: string) {
  const verification = (await getLatestVerifications([propertyId])).get(propertyId) ?? null;
  return {
    verification,
    needsConfirmation: requiresModeratorConfirmation(verification),
    reason: confirmationReason(verification),
  };
}

export async function approveProperty(
  input: ApprovePropertyInput,
): Promise<ApprovePropertyResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  // C4 : une annonce « suspecte », ou sans analyse terminée, ne se valide
  // qu'avec la confirmation explicite du modérateur (contrôle serveur). Un
  // score ne rejette jamais une annonce : c'est le modérateur qui décide.
  const { verification, needsConfirmation, reason } = await moderationGuardFor(input.propertyId);
  if (needsConfirmation && input.confirmSuspect !== true) {
    return {
      success: false,
      confirmationRequired: true,
      error: `${reason} : confirmez avoir vérifié l'annonce avant de la valider.`,
    };
  }

  // Publie RÉELLEMENT l'annonce (statut AVAILABLE) — sans ça l'annonce
  // restait en attente malgré l'« approbation ».
  const adminDb = createAdminClient() as unknown as SupabaseClient;
  const { data: approvedRows, error: statusErr } = await adminDb
    .from("properties")
    .update({ status: "AVAILABLE", approved_at: new Date().toISOString() })
    .eq("id", input.propertyId)
    .select("owner_id, title");
  if (statusErr) {
    return { success: false, error: "Impossible de publier l'annonce." };
  }

  // Fraîcheur (C3) : la validation vaut point de départ, journalisée.
  if ((approvedRows as unknown[] | null)?.length) {
    await resetAvailability(input.propertyId, "RESET_ON_APPROVAL", guard.adminId, "moderation").catch((e) =>
      console.error("[admin] fraîcheur validation:", e instanceof Error ? e.message : e),
    );
  }

  // Points Kaabo (+250) : une seule fois par annonce, à sa première validation.
  const approved = (approvedRows as { owner_id: string; title: string | null }[] | null)?.[0];
  await awardListingPointsOnce(
    approved?.owner_id,
    input.propertyId,
    approved?.title ?? input.propertyTitle,
  );

  const subject = `Annonce publiée : ${input.propertyTitle}`;
  const html = layout(
    `<h2 style="margin:0 0 16px; color:${BRAND_NAVY}; font-size:22px;">Votre annonce est en ligne !</h2>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Bonjour ${esc(input.ownerName)},
    </p>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Bonne nouvelle : votre annonce a été approuvée par notre équipe et est désormais visible
      sur Kaabo. Les locataires intéressés peuvent dès maintenant vous contacter.
    </p>
    <div style="background-color:#ecfdf5; border-left:4px solid ${BRAND_GREEN}; padding:16px; margin:16px 0; border-radius:4px;">
      <p style="margin:0 0 4px; font-size:13px; color:#065f46; font-weight:600;">Annonce publiée</p>
      <p style="margin:0; font-size:16px; font-weight:600; color:${BRAND_NAVY};">${esc(input.propertyTitle)}</p>
      <p style="margin:4px 0 0; font-size:12px; color:#6b7280;">Référence : #${esc(input.propertyId)}</p>
    </div>
    ${ctaButton("Voir mon annonce", `${APP_URL}/dashboard/owner/properties`, BRAND_GREEN)}`,
    `Annonce ${input.propertyTitle} publiée`,
  );

  // Destinataire lu en base (jamais l'adresse transmise par le navigateur).
  const { data: ownerRow } = approved?.owner_id
    ? await adminDb.from("users").select("email").eq("id", approved.owner_id).maybeSingle()
    : { data: null };
  const ownerEmail = (ownerRow as { email?: string | null } | null)?.email ?? null;
  const emailSent = ownerEmail ? await trySendEmail(ownerEmail, subject, html) : false;

  await writeAuditLog({
    action: "PROPERTY_APPROVED",
    targetType: "PROPERTY",
    targetId: input.propertyId,
    targetLabel: input.propertyTitle,
    // Journal de la décision : score, verdict, version des règles, confirmation.
    metadata: {
      riskScore: verification?.riskScore ?? null,
      verdict: verification?.verdict ?? null,
      analysisStatus: verification?.status ?? "AUCUNE",
      analysisStale: verification?.stale ?? null,
      rulesVersion: verification?.rulesVersion ?? null,
      confirmedByModerator: needsConfirmation,
    },
    reason: needsConfirmation ? `Validation confirmée explicitement par le modérateur (${reason})` : undefined,
  });

  return { success: true, emailSent };
}

// ---------------------------------------------------------------------------
// 3. Rejeter une annonce
// ---------------------------------------------------------------------------

export interface RejectPropertyInput {
  propertyId: string;
  propertyTitle: string;
  ownerEmail: string;
  ownerName: string;
  reason: string;
}

export async function rejectProperty(
  input: RejectPropertyInput,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  // Repasse l'annonce en brouillon (le propriétaire pourra corriger + resoumettre).
  const adminDb = createAdminClient() as unknown as SupabaseClient;
  const { data: rejectedRows, error: rejectErr } = await adminDb
    .from("properties")
    // approved_at effacé : le propriétaire ne peut pas remettre en ligne
    // une annonce rejetée sans nouvelle validation (garde-fou 00078).
    .update({ status: "DRAFT", approved_at: null })
    .eq("id", input.propertyId)
    .select("owner_id");
  if (rejectErr || !(rejectedRows as unknown[] | null)?.length) {
    return { success: false, error: "Impossible de rejeter l'annonce." };
  }
  // Destinataire lu en base (jamais l'adresse transmise par le navigateur).
  const rejectedOwner = (rejectedRows as { owner_id: string }[])[0].owner_id;
  const { data: rejectedOwnerRow } = await adminDb.from("users").select("email").eq("id", rejectedOwner).maybeSingle();
  const rejectedOwnerEmail = (rejectedOwnerRow as { email?: string | null } | null)?.email ?? null;

  const subject = `Annonce rejetée : ${input.propertyTitle}`;
  const html = layout(
    `<h2 style="margin:0 0 16px; color:${BRAND_NAVY}; font-size:22px;">Votre annonce n'a pas été publiée</h2>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Bonjour ${esc(input.ownerName)},
    </p>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Après examen, notre équipe de modération n'a pas pu valider la publication de votre annonce
      <strong>${esc(input.propertyTitle)}</strong> (référence #${esc(input.propertyId)}).
    </p>
    ${reasonBlock(input.reason)}
    <p style="margin:16px 0; line-height:1.6; font-size:15px;">
      Vous pouvez modifier votre annonce en tenant compte de ces remarques puis la soumettre à
      nouveau pour validation.
    </p>
    ${ctaButton("Modifier mon annonce", `${APP_URL}/dashboard/owner/properties`)}`,
    `Annonce ${input.propertyTitle} rejetée`,
  );

  const emailSent = rejectedOwnerEmail ? await trySendEmail(rejectedOwnerEmail, subject, html) : false;

  await writeAuditLog({
    action: "PROPERTY_REJECTED",
    targetType: "PROPERTY",
    targetId: input.propertyId,
    targetLabel: input.propertyTitle,
    reason: input.reason,
  });

  return { success: true, emailSent };
}

// ---------------------------------------------------------------------------
// 4. Approuver une vérification d'identité
// ---------------------------------------------------------------------------

export interface ApproveIdentityInput {
  userId: string;
  userEmail: string;
  userName: string;
}

export async function approveIdentity(
  input: ApproveIdentityInput,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  // Écrit RÉELLEMENT la validation en base (sinon le badge restait "en
  // attente" malgré l'approbation).
  const adminDb = createAdminClient() as unknown as SupabaseClient;
  const nowIso = new Date().toISOString();

  const { error: verifErr } = await adminDb
    .from("identity_verifications")
    .update({
      status: "APPROVED",
      reviewed_by: guard.adminId,
      reviewed_at: nowIso,
      rejection_reason: null,
    })
    .eq("user_id", input.userId);
  if (verifErr) {
    return { success: false, error: "Impossible de valider la pièce." };
  }

  await adminDb
    .from("users")
    .update({ verification_status: "APPROVED", is_verified: true })
    .eq("id", input.userId);

  await writeAuditLog({
    action: "KYC_APPROVED",
    targetType: "USER",
    targetId: input.userId,
    targetLabel: input.userName,
  });

  // Complétion du parrainage : la validation KYC du filleul déclenche la
  // récompense du parrain (+1000 points), une seule fois.
  try {
    const { data: referral } = await adminDb
      .from("referrals")
      .select("id, referrer_id, status")
      .eq("referred_id", input.userId)
      .eq("status", "PENDING")
      .maybeSingle();
    const ref = referral as
      | { id: string; referrer_id: string; status: string }
      | null;
    if (ref?.referrer_id) {
      await adminDb
        .from("referrals")
        .update({
          status: "COMPLETED",
          points_awarded: 1000,
          completed_at: nowIso,
        })
        .eq("id", ref.id);
      await awardPoints(
        ref.referrer_id,
        "REFERRAL",
        `Parrainage validé — ${input.userName}`,
        1000,
        { referred_id: input.userId },
      );
      await notifyUser({
        userId: ref.referrer_id,
        type: "system",
        title: "Parrainage validé",
        body: `${input.userName} a validé son identité. Vous gagnez 1000 points Kaabo !`,
        link: "/referral",
        eventRef: `referral:${input.userId}`,
        email: false,
      });
    }
  } catch (err) {
    console.error("[admin] complétion parrainage:", err);
  }

  const subject = "Identité vérifiée — badge de confiance Kaabo";
  const html = layout(
    `<h2 style="margin:0 0 16px; color:${BRAND_NAVY}; font-size:22px;">Votre identité est vérifiée</h2>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Bonjour ${esc(input.userName)},
    </p>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Excellente nouvelle : votre pièce d'identité a été validée par notre équipe.
      Votre compte affiche désormais le badge <strong style="color:${BRAND_GREEN};">Identité vérifiée</strong>
      qui rassure vos interlocuteurs et accélère vos échanges sur la plateforme.
    </p>
    <div style="background-color:#ecfdf5; border-left:4px solid ${BRAND_GREEN}; padding:16px; margin:16px 0; border-radius:4px;">
      <p style="margin:0; font-size:14px; line-height:1.5; color:#065f46;">
        <strong>Badge activé.</strong> Vous bénéficiez d'une meilleure visibilité et de plus
        de confiance auprès des autres utilisateurs.
      </p>
    </div>
    ${ctaButton("Voir mon profil", `${APP_URL}/profile`, BRAND_GREEN)}`,
    "Identité vérifiée",
  );

  const emailSent = await trySendEmail(input.userEmail, subject, html);
  revalidatePath("/admin/documents");
  revalidatePath("/admin/audit-log");
  return { success: true, emailSent };
}

// ---------------------------------------------------------------------------
// 5. Rejeter une vérification d'identité
// ---------------------------------------------------------------------------

export interface RejectIdentityInput {
  userId: string;
  userEmail: string;
  userName: string;
  reason: string;
}

export async function rejectIdentity(
  input: RejectIdentityInput,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  // Persiste le rejet en base (statut + motif).
  const adminDb = createAdminClient() as unknown as SupabaseClient;
  const { error: verifErr } = await adminDb
    .from("identity_verifications")
    .update({
      status: "REJECTED",
      reviewed_by: guard.adminId,
      reviewed_at: new Date().toISOString(),
      rejection_reason: input.reason,
    })
    .eq("user_id", input.userId);
  if (verifErr) {
    return { success: false, error: "Impossible d'enregistrer le rejet." };
  }

  await adminDb
    .from("users")
    .update({ verification_status: "REJECTED", is_verified: false })
    .eq("id", input.userId);

  await writeAuditLog({
    action: "KYC_REJECTED",
    targetType: "USER",
    targetId: input.userId,
    targetLabel: input.userName,
    reason: input.reason,
  });

  const subject = "Pièce d'identité non conforme — Kaabo";
  const html = layout(
    `<h2 style="margin:0 0 16px; color:${BRAND_NAVY}; font-size:22px;">Votre pièce d'identité n'a pas été validée</h2>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Bonjour ${esc(input.userName)},
    </p>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Après vérification, votre pièce d'identité n'a pas pu être acceptée par notre équipe.
      Vous pouvez recommencer la procédure en corrigeant le problème identifié ci-dessous.
    </p>
    ${reasonBlock(input.reason)}
    <p style="margin:16px 0; line-height:1.6; font-size:15px;">
      Conseils : pièce dans une zone bien éclairée, photo nette et non rognée, selfie
      correspondant au document.
    </p>
    ${ctaButton("Recommencer la vérification", `${APP_URL}/verify-identity`)}`,
    "Pièce d'identité non conforme",
  );

  const emailSent = await trySendEmail(input.userEmail, subject, html);
  revalidatePath("/admin/documents");
  revalidatePath("/admin/audit-log");
  return { success: true, emailSent };
}

// ---------------------------------------------------------------------------
// 6. Résoudre un litige
// ---------------------------------------------------------------------------

export interface ResolveDisputeInput {
  disputeId: string;
  plaintiffEmail?: string;
  plaintiffName?: string;
  note: string;
}

export async function resolveDispute(
  input: ResolveDisputeInput,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  if (!input.plaintiffEmail) {
    return { success: true, emailSent: false };
  }

  const subject = `Litige #${input.disputeId} résolu`;
  const html = layout(
    `<h2 style="margin:0 0 16px; color:${BRAND_NAVY}; font-size:22px;">Votre litige a été résolu</h2>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Bonjour ${esc(input.plaintiffName ?? "")},
    </p>
    <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
      Notre équipe de modération a traité votre signalement
      <strong>#${esc(input.disputeId)}</strong>. Voici la conclusion :
    </p>
    <div style="background-color:#eff6ff; border-left:4px solid ${BRAND_BLUE}; padding:14px 16px; margin:16px 0; border-radius:4px;">
      <p style="margin:0 0 4px; font-size:12px; font-weight:600; text-transform:uppercase; letter-spacing:0.05em; color:${BRAND_BLUE};">Décision</p>
      <p style="margin:0; font-size:14px; line-height:1.5; color:#1f2937;">${esc(input.note)}</p>
    </div>
    <p style="margin:16px 0; line-height:1.6; font-size:15px;">
      Si vous estimez que cette décision mérite d'être réexaminée, vous pouvez répondre à cet email
      ou contacter notre équipe support sous 7 jours.
    </p>
    ${ctaButton("Contacter le support", `${APP_URL}/contact`)}`,
    `Litige ${input.disputeId} résolu`,
  );

  const emailSent = await trySendEmail(input.plaintiffEmail, subject, html);
  return { success: true, emailSent };
}

// ===========================================================================
// 7. Modération des agences B2B (users où role = 'AGENCY')
// ===========================================================================
//
// Ces actions écrivent réellement dans `public.users` via le client
// service_role (bypass RLS) après vérification du rôle ADMIN du caller.
// Le statut d'une agence est dérivé côté affichage (cf. /admin/agencies)
// depuis `verification_status` :
//   - APPROVED  → ACTIVE
//   - REJECTED  → SUSPENDED
//   - PENDING / UNVERIFIED → KYC en attente
// ===========================================================================

/** Convention de retour homogène avec les autres actions du projet. */
export type AgencyActionResult =
  | { success: true }
  | { success: false; error: string };

/** Vérifie que le caller est admin. Renvoie l'id admin en cas de succès. */
async function assertAdmin(): Promise<
  { ok: true; adminId: string } | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { ok: false, error: "Non authentifié." };

  const { data: profile } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if ((profile as { role?: string } | null)?.role !== "ADMIN") {
    return { ok: false, error: "Accès réservé aux administrateurs." };
  }

  return { ok: true, adminId: user.id };
}

/**
 * Récupère le profil agence ciblé (nom + email) et garantit que la cible
 * est bien une agence. Utilise le service_role pour fiabiliser la lecture.
 */
async function loadAgency(
  admin: SupabaseClient,
  userId: string,
): Promise<
  | { ok: true; name: string; email: string }
  | { ok: false; error: string }
> {
  const { data, error } = await admin
    .from("users")
    .select("first_name, last_name, email, role")
    .eq("id", userId)
    .maybeSingle();

  if (error || !data) {
    return { ok: false, error: "Agence introuvable." };
  }

  const row = data as {
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    role: string | null;
  };

  if (row.role !== "AGENCY") {
    return { ok: false, error: "Cet utilisateur n'est pas une agence." };
  }

  const name =
    `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() ||
    (row.email ?? "Agence");

  return { ok: true, name, email: row.email ?? "" };
}

/** Best-effort : notification in-app pour l'agence (jamais throw). */
async function notifyAgency(
  admin: SupabaseClient,
  userId: string,
  type: string,
  title: string,
  body: string,
): Promise<void> {
  try {
    await admin.from("notifications").insert({
      user_id: userId,
      type,
      title,
      body,
      link: "/agency/settings",
    });
  } catch (err) {
    console.warn("[admin.agency] notification skipped:", err);
  }
}

/**
 * Active / désactive le badge "vérifiée" d'une agence (KYC).
 *  - verified=true  → is_verified=true, verification_status='APPROVED'
 *  - verified=false → is_verified=false, verification_status='UNVERIFIED'
 */
export async function setAgencyVerified(
  userId: string,
  verified: boolean,
): Promise<AgencyActionResult> {
  if (!userId) return { success: false, error: "Identifiant manquant." };

  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  const admin = createAdminClient() as unknown as SupabaseClient;

  const agency = await loadAgency(admin, userId);
  if (!agency.ok) return { success: false, error: agency.error };

  const { error } = await admin
    .from("users")
    .update({
      is_verified: verified,
      verification_status: verified ? "APPROVED" : "UNVERIFIED",
    })
    .eq("id", userId);

  if (error) {
    return {
      success: false,
      error: "Impossible de mettre à jour le statut de vérification.",
    };
  }

  await notifyAgency(
    admin,
    userId,
    verified ? "agency_verified" : "agency_unverified",
    verified ? "Agence vérifiée" : "Vérification retirée",
    verified
      ? "Votre agence a été vérifiée par l'équipe Kaabo. Le badge de confiance est activé."
      : "Le badge de vérification de votre agence a été retiré. Contactez le support pour en savoir plus.",
  );

  await writeAuditLog({
    action: verified ? "AGENCY_VERIFIED" : "AGENCY_UNVERIFIED",
    targetType: "AGENCY",
    targetId: userId,
    targetLabel: agency.name,
  });

  revalidatePath("/admin/agencies");
  revalidatePath("/admin/audit-log");

  return { success: true };
}

/**
 * Suspend ou réactive une agence.
 *  - "SUSPEND"   → verification_status='REJECTED' (affiché "Suspendu")
 *  - "ACTIVATE"  → verification_status='APPROVED', is_verified=true
 */
export async function setAgencyStatus(
  userId: string,
  action: "SUSPEND" | "ACTIVATE",
  reason?: string,
): Promise<AgencyActionResult> {
  if (!userId) return { success: false, error: "Identifiant manquant." };
  if (action !== "SUSPEND" && action !== "ACTIVATE") {
    return { success: false, error: "Action invalide." };
  }

  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  const admin = createAdminClient() as unknown as SupabaseClient;

  const agency = await loadAgency(admin, userId);
  if (!agency.ok) return { success: false, error: agency.error };

  const suspend = action === "SUSPEND";

  const { error } = await admin
    .from("users")
    .update(
      suspend
        ? { verification_status: "REJECTED" }
        : { verification_status: "APPROVED", is_verified: true },
    )
    .eq("id", userId);

  if (error) {
    return {
      success: false,
      error: suspend
        ? "Impossible de suspendre l'agence."
        : "Impossible de réactiver l'agence.",
    };
  }

  const trimmedReason = reason?.trim() || undefined;

  await notifyAgency(
    admin,
    userId,
    suspend ? "agency_suspended" : "agency_reactivated",
    suspend ? "Agence suspendue" : "Agence réactivée",
    suspend
      ? trimmedReason
        ? `Votre agence a été suspendue. Motif : ${trimmedReason}`
        : "Votre agence a été suspendue par l'équipe Kaabo. Contactez le support."
      : "Votre agence a été réactivée. Vous pouvez de nouveau utiliser tous les services Kaabo.",
  );

  // Email best-effort à l'agence lors d'une suspension (template existant).
  if (suspend && agency.email) {
    const subject = "Votre agence Kaabo a été suspendue";
    const html = layout(
      `<h2 style="margin:0 0 16px; color:${BRAND_NAVY}; font-size:22px;">Suspension de votre agence</h2>
      <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
        Bonjour ${esc(agency.name)},
      </p>
      <p style="margin:0 0 16px; line-height:1.6; font-size:15px;">
        Nous vous informons que votre agence a été suspendue sur Kaabo. Pendant cette période,
        vos annonces ne sont plus mises en avant et certains services sont restreints.
      </p>
      ${trimmedReason ? reasonBlock(trimmedReason) : ""}
      <p style="margin:16px 0; line-height:1.6; font-size:15px;">
        Pour contester cette décision ou obtenir des précisions, contactez notre équipe.
      </p>
      ${ctaButton("Contacter le support", `${APP_URL}/contact`)}`,
      "Suspension de votre agence Kaabo",
    );
    await trySendEmail(agency.email, subject, html);
  }

  await writeAuditLog({
    action: suspend ? "AGENCY_SUSPENDED" : "AGENCY_REACTIVATED",
    targetType: "AGENCY",
    targetId: userId,
    targetLabel: agency.name,
    reason: trimmedReason,
  });

  revalidatePath("/admin/agencies");
  revalidatePath("/admin/audit-log");

  return { success: true };
}

// ===========================================================================
// 8. Modération d'annonce (masquer / mettre en avant / supprimer)
//    Utilisent le service_role (l'admin n'est pas le propriétaire) + audit.
// ===========================================================================

/**
 * Masque ou réaffiche une annonce.
 * `hide=true` → statut UNAVAILABLE (retirée du marché public).
 * `hide=false` → statut AVAILABLE (republiée).
 */
export async function adminSetPropertyHidden(
  propertyId: string,
  hide: boolean,
  /** C4 : confirmation explicite, exigée pour réafficher selon la même règle que la validation. */
  confirmSuspect?: boolean,
): Promise<ApprovePropertyResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };
  if (!propertyId) return { success: false, error: "Identifiant manquant." };

  const adminDb = createAdminClient() as unknown as SupabaseClient;
  const { data: prop } = await adminDb
    .from("properties")
    .select("title, status")
    .eq("id", propertyId)
    .maybeSingle();
  const currentStatus = (prop as { status?: string } | null)?.status;

  // C4 : une annonce en attente ou en brouillon se décide dans la file de
  // modération (Valider / Rejeter), jamais par « Masquer puis Réafficher ».
  if (currentStatus === "PENDING_REVIEW" || currentStatus === "DRAFT") {
    return { success: false, error: "Annonce non validée : utilisez « Valider » ou « Rejeter » dans la file de modération." };
  }
  let reshowGuard: Awaited<ReturnType<typeof moderationGuardFor>> | null = null;
  if (!hide) {
    reshowGuard = await moderationGuardFor(propertyId);
    if (reshowGuard.needsConfirmation && confirmSuspect !== true) {
      return {
        success: false,
        confirmationRequired: true,
        error: `${reshowGuard.reason} : confirmez avoir vérifié l'annonce avant de la réafficher.`,
      };
    }
  }

  const { error } = await adminDb
    .from("properties")
    // Masquage : validation retirée (le propriétaire ne peut pas annuler la
    // décision). Réaffichage : vaut validation par l'administration.
    .update(
      hide
        ? { status: "UNAVAILABLE", approved_at: null }
        : { status: "AVAILABLE", approved_at: new Date().toISOString() },
    )
    .eq("id", propertyId);
  if (error) {
    return { success: false, error: "Impossible de modifier l'annonce." };
  }

  // Réaffichage par la modération : point de départ de la fraîcheur (C3).
  if (!hide) {
    await resetAvailability(propertyId, "RESET_ON_APPROVAL", guard.adminId, "moderation").catch((e) =>
      console.error("[admin] fraîcheur réaffichage:", e instanceof Error ? e.message : e),
    );
  }

  await writeAuditLog({
    action: "PROPERTY_HIDDEN",
    targetType: "PROPERTY",
    targetId: propertyId,
    targetLabel: (prop as { title?: string } | null)?.title ?? propertyId,
    reason: hide
      ? "Masquée par l'admin"
      : reshowGuard?.needsConfirmation
        ? `Réaffichée par l'admin, confirmation explicite (${reshowGuard.reason})`
        : "Réaffichée par l'admin",
    metadata: hide
      ? undefined
      : {
          riskScore: reshowGuard?.verification?.riskScore ?? null,
          verdict: reshowGuard?.verification?.verdict ?? null,
          rulesVersion: reshowGuard?.verification?.rulesVersion ?? null,
          confirmedByModerator: reshowGuard?.needsConfirmation ?? false,
        },
  });

  revalidatePath("/admin/properties");
  revalidatePath("/admin/audit-log");
  return { success: true };
}

/**
 * Active / désactive la mise en avant d'une annonce (boost "featured" éditorial,
 * offert par la plateforme). Crée un boost ACTIVE longue durée, ou expire les
 * boosts actifs existants si l'annonce est déjà mise en avant.
 */
export async function adminToggleFeatured(
  propertyId: string,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };
  if (!propertyId) return { success: false, error: "Identifiant manquant." };

  const adminDb = createAdminClient() as unknown as SupabaseClient;

  const { data: prop } = await adminDb
    .from("properties")
    .select("title, owner_id")
    .eq("id", propertyId)
    .maybeSingle();
  const property = prop as { title?: string; owner_id?: string } | null;
  if (!property?.owner_id) {
    return { success: false, error: "Annonce introuvable." };
  }

  const nowIso = new Date().toISOString();
  const { data: activeBoosts } = await adminDb
    .from("property_boosts")
    .select("id")
    .eq("property_id", propertyId)
    .eq("status", "ACTIVE")
    .gt("ends_at", nowIso);

  const isFeatured = (activeBoosts?.length ?? 0) > 0;

  if (isFeatured) {
    // Retirer la mise en avant : on expire les boosts actifs.
    await adminDb
      .from("property_boosts")
      .update({ status: "CANCELLED" })
      .eq("property_id", propertyId)
      .eq("status", "ACTIVE");
  } else {
    // Mettre en avant : boost éditorial offert (1 an).
    const ends = new Date();
    ends.setFullYear(ends.getFullYear() + 1);
    const { error } = await adminDb.from("property_boosts").insert({
      property_id: propertyId,
      user_id: property.owner_id,
      plan: "featured",
      amount: 0,
      starts_at: nowIso,
      ends_at: ends.toISOString(),
      status: "ACTIVE",
    });
    if (error) {
      return { success: false, error: "Impossible de mettre en avant l'annonce." };
    }
  }

  await writeAuditLog({
    action: "PROPERTY_FEATURED",
    targetType: "PROPERTY",
    targetId: propertyId,
    targetLabel: property.title ?? propertyId,
    reason: isFeatured ? "Mise en avant retirée" : "Mise en avant activée",
  });

  revalidatePath("/admin/properties");
  revalidatePath("/admin/audit-log");
  return { success: true };
}

/**
 * Supprime définitivement une annonce (et ses dépendances via ON DELETE CASCADE).
 * Réservé à l'admin. Action irréversible → à confirmer côté UI.
 */
export async function adminDeleteProperty(
  propertyId: string,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };
  if (!propertyId) return { success: false, error: "Identifiant manquant." };

  const adminDb = createAdminClient() as unknown as SupabaseClient;
  const { data: prop } = await adminDb
    .from("properties")
    .select("title")
    .eq("id", propertyId)
    .maybeSingle();

  const { error } = await adminDb
    .from("properties")
    .delete()
    .eq("id", propertyId);
  if (error) {
    return { success: false, error: "Impossible de supprimer l'annonce." };
  }

  await writeAuditLog({
    action: "OTHER",
    targetType: "PROPERTY",
    targetId: propertyId,
    targetLabel: (prop as { title?: string } | null)?.title ?? propertyId,
    reason: "Annonce supprimée par l'admin",
  });

  revalidatePath("/admin/properties");
  revalidatePath("/admin/audit-log");
  return { success: true };
}

// ===========================================================================
// 9. Notifier le renouvellement d'un contrat (proprio + locataire)
// ===========================================================================

/**
 * Envoie une notification in-app de renouvellement au propriétaire et au
 * locataire d'un contrat proche de l'échéance. Best-effort côté email.
 */
export async function notifyContractRenewal(
  contractId: string,
): Promise<AdminActionResult> {
  const guard = await assertAdmin();
  if (!guard.ok) return { success: false, error: guard.error };
  if (!contractId) return { success: false, error: "Contrat introuvable." };

  const adminDb = createAdminClient() as unknown as SupabaseClient;
  const { data: contract } = await adminDb
    .from("contracts")
    .select(
      `id,
       rental:rentals!contracts_rental_id_fkey(
         tenant_id,
         property:properties!rentals_property_id_fkey(owner_id, title)
       )`,
    )
    .eq("id", contractId)
    .maybeSingle();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r: any = (contract as any)?.rental;
  const tenantId = r?.tenant_id as string | undefined;
  const ownerId = r?.property?.owner_id as string | undefined;
  const propertyTitle = (r?.property?.title as string | undefined) ?? "votre logement";

  if (!tenantId && !ownerId) {
    return { success: false, error: "Parties du contrat introuvables." };
  }

  const title = "Renouvellement de bail à préparer";
  const body = `Le contrat pour « ${propertyTitle} » arrive à échéance. Pensez à préparer son renouvellement.`;

  const targets = [tenantId, ownerId].filter(Boolean) as string[];
  for (const userId of targets) {
    await notifyUser({
      userId,
      type: "system",
      title,
      body,
      link: "/contracts",
      eventRef: `admin-contract:${userId}`,
      email: false,
    });
  }

  await writeAuditLog({
    action: "OTHER",
    targetType: "CONTRACT",
    targetId: contractId,
    targetLabel: propertyTitle,
    reason: "Notification de renouvellement envoyée",
  });

  revalidatePath("/admin/contracts");
  return { success: true };
}
