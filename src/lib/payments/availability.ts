import "server-only";

/**
 * Ce qui est réellement activé en production. Sert à ne jamais présenter
 * comme disponible un service qui n'est que du code non configuré.
 */

/** Les clés d'un prestataire de paiement sont-elles présentes ? */
export function paymentsConfigured(): boolean {
  return providerKeysPresent();
}

/**
 * Paiement Mobile Money ouvert au public : il faut les clés d'un prestataire
 * ET l'interrupteur PAYMENTS_ENABLED=true, à n'activer qu'après un premier
 * paiement réel validé de bout en bout (encaissement, notification, reçu).
 */
export function paymentsLive(): boolean {
  return process.env.PAYMENTS_ENABLED === "true" && providerKeysPresent();
}

function providerKeysPresent(): boolean {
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
