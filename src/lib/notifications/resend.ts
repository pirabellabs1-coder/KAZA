import 'server-only';
import { createHash } from 'node:crypto';

// =============================================================================
// Kaabo - Resend email helper
// Wave 3 - Kwame Asante
//
// Wrapper minimaliste autour de l'API Resend (https://resend.com/docs/api).
// En l'absence de `RESEND_API_KEY`, on tombe en mode DEV (log console) afin
// que le tunnel notification soit testable sans facturation ni domaine vérifié.
// =============================================================================

export interface EmailResult {
  success: boolean;
  id?: string;
  error?: string;
}

interface ResendSuccessResponse {
  id: string;
}

interface ResendErrorResponse {
  message?: string;
  name?: string;
}

/**
 * Envoie un email transactionnel via Resend.
 *
 * @param to       Destinataire (string) ou liste de destinataires.
 * @param subject  Sujet de l'email.
 * @param html     Corps HTML — Resend fait le rendu plain-text auto si omis.
 */
export async function sendEmail(
  to: string | string[],
  subject: string,
  html: string,
  /** En-têtes supplémentaires (ex. List-Unsubscribe des alertes, Lot 2 C2). */
  options: { headers?: Record<string, string> } = {},
): Promise<EmailResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.NOTIFICATIONS_FROM_EMAIL ?? 'noreply@immo-kaabo.com';
  const fromName = process.env.NOTIFICATIONS_FROM_NAME ?? 'Kaabo';
  const from = `${fromName} <${fromEmail}>`;

  const recipients = Array.isArray(to) ? to : [to];

  // Mode DEV : pas de clé API → on logge et on retourne success.
  if (!apiKey) {
    console.log(
      '[RESEND DEV]',
      'to=',
      recipients.join(','),
      'subject=',
      subject,
    );
    return { success: true, id: 'dev-' + Date.now().toString(36) };
  }

  const body = JSON.stringify({
    from,
    to: recipients,
    subject,
    html,
    // Les réponses arrivent dans la boîte de contact, pas sur « noreply ».
    reply_to: process.env.NOTIFICATIONS_CONTACT_EMAIL ?? 'contact@immo-kaabo.com',
    ...(options.headers && Object.keys(options.headers).length > 0 ? { headers: options.headers } : {}),
  });
  // Même e-mail = même clé : Resend ignore les doublons pendant 24 h, ce qui
  // rend les nouvelles tentatives sans risque d'envoi multiple.
  const idempotencyKey = createHash('sha256').update(body).digest('hex').slice(0, 48);

  let lastError = 'Unknown Resend error';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt * 800));
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });

      const json = (await res.json().catch(() => ({}))) as
        | ResendSuccessResponse
        | ResendErrorResponse;

      if (res.ok) return { success: true, id: (json as ResendSuccessResponse).id };

      lastError = (json as ResendErrorResponse).message ?? `Resend HTTP ${res.status}`;
      // Erreur définitive (adresse invalide, clé refusée…) : inutile d'insister.
      if (res.status !== 429 && res.status < 500) break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Unknown Resend error';
    }
  }
  console.error('[resend] error:', lastError);
  return { success: false, error: lastError };
}
