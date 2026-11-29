import "server-only";

import { timingSafeEqual } from "node:crypto";

/** Le jeton du lien de paiement de test est-il le bon ? Faux si la fonction est désactivée. */
export function isPaymentTestToken(token: string | undefined | null): boolean {
  const expected = process.env.PAYMENT_TEST_TOKEN;
  if (!expected || !token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
