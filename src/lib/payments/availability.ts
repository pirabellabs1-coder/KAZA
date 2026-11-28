import "server-only";

/**
 * Ce qui est réellement activé en production. Sert à ne jamais présenter
 * comme disponible un service qui n'est que du code non configuré.
 */

/** Paiement Mobile Money : vrai seulement si un prestataire est configuré. */
export function paymentsLive(): boolean {
  const feexpay = Boolean(process.env.FEEXPAY_API_KEY && process.env.FEEXPAY_SHOP_ID);
  const kkiapay = Boolean(
    process.env.KKIAPAY_PUBLIC_KEY && process.env.KKIAPAY_PRIVATE_KEY && process.env.KKIAPAY_SECRET,
  );
  return feexpay || kkiapay;
}

/**
 * Séquestre et portefeuille (fonds détenus pour le compte de tiers) : jamais
 * actifs par défaut. À n'activer (ESCROW_ENABLED=true) qu'après validation
 * réglementaire (BCEAO / UEMOA) avec un partenaire habilité.
 */
export function escrowLive(): boolean {
  return paymentsLive() && process.env.ESCROW_ENABLED === "true";
}

/** E-mails transactionnels réellement envoyés (sinon simple journalisation). */
export function emailLive(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}
