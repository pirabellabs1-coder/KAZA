import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import {
  type CreateMobileMoneyInput,
  type CreatePaymentInput,
  type PaymentResult,
  type TransactionStatus,
  type WebhookEvent,
  PaymentProviderError,
  mapFeexpayStatus,
  normalizeProviderMetadata,
} from "./types";
import { dialCodeFor } from "./feexpay-countries";

// =============================================================================
// FeexPay — Client d'integration (Mobile Money + carte, Afrique de l'Ouest)
// Docs : https://docs.feexpay.me  •  API : https://api.feexpay.me
//
// Auth : header `Authorization: Bearer <FEEXPAY_API_KEY>` (cle secrete, jamais
// exposee cote client) + `shop` (identifiant marchand) dans le corps.
//
// Flux Mobile Money (Benin — MTN / MOOV / CELTIIS) : ENCAISSEMENT DIRECT.
//   POST /api/transactions/requesttopay/integration  ->  { status, reference }
//   Le client valide la transaction sur son telephone (USSD / appli operateur).
//   On confirme ensuite via le GET status (polling on-page + webhook).
//
// Flux carte : POST /api/transactions/card/inittransact/integration
//   -> { status, url, transref }  ->  redirection vers `url` (page hostee).
//
// Verification : GET /api/transactions/getrequesttopay/integration/{reference}
//   -> { status, amount, payer: { partyId } }  (source de verite autoritaire).
// =============================================================================

// API FeexPay v2 (docs.feexpay.me). L'ancienne adresse api.feexpay.me (v1) ne
// répond plus. Une clé de test (« test_… ») vise automatiquement le bac à
// sable, où aucun argent ne circule ; FEEXPAY_API_BASE permet de forcer.
const LIVE_URL = "https://api-v2.feexpay.me";
const SANDBOX_URL = "https://sandbox-api.feexpay.me";

function baseUrl(apiKey: string): string {
  const forced = process.env.FEEXPAY_API_BASE?.replace(/\/$/, "");
  if (forced) return forced;
  return /^test[_-]/i.test(apiKey) ? SANDBOX_URL : LIVE_URL;
}

/**
 * Valeur « réseau » du catalogue Kaabo → canal de l'API v2
 * (POST /api/transactions/public/requesttopay/{canal}).
 */
const CHANNELS: Record<string, string> = {
  MTN: "mtn",
  MOOV: "moov",
  CELTIIS: "celtiis_bj",
  "MTN CI": "mtn_ci",
  "MOOV CI": "moov_ci",
  "ORANGE CI": "orange_ci",
  "WAVE CI": "wave_ci",
  "TOGOCOM TG": "togocom_tg",
  "MOOV TG": "moov_tg",
  "ORANGE BF": "orange_bf",
  "MOOV BF": "moov_bf",
  "WAVE BF": "wave_bf",
  "MTN CG": "mtn_cg",
  "ORANGE SN": "orange_sn",
  "FREE SN": "free_sn",
  "WAVE SN": "wave_sn",
};

/** Les métadonnées partent telles quelles dans `callback_info` (objet JSON). */
function callbackInfo(input: { metadata?: Record<string, string>; rentalId?: string }): Record<string, string> {
  return { ...(input.metadata ?? {}), ...(input.rentalId ? { custom_id: input.rentalId } : {}) };
}

function getConfig() {
  const apiKey = process.env.FEEXPAY_API_KEY;
  const shopId = process.env.FEEXPAY_SHOP_ID;
  const webhookSecret = process.env.FEEXPAY_WEBHOOK_SECRET;

  if (!apiKey || !shopId) {
    throw new PaymentProviderError(
      "feexpay",
      "Configuration FeexPay manquante (FEEXPAY_API_KEY / FEEXPAY_SHOP_ID).",
    );
  }
  return { apiKey, shopId, webhookSecret };
}

function buildHeaders(apiKey: string): HeadersInit {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

/**
 * Normalise un numero de telephone vers le format international sans `+` attendu
 * par FeexPay (ex: "2290197000000"). Retire espaces, tirets, points, un
 * eventuel `+` ou `00` en tete, puis prefixe l'indicatif du pays si absent.
 */
export function normalizePhone(raw: string, countryCode = "BJ"): string {
  const dial = dialCodeFor(countryCode);
  let digits = (raw ?? "").replace(/[^\d+]/g, "");
  digits = digits.replace(/^\+/, "").replace(/^00/, "");
  if (!digits.startsWith(dial)) {
    digits = `${dial}${digits}`;
  }
  return digits;
}

interface FeexpayCreateResponse {
  status?: string;
  reference?: string;
  transref?: string;
  url?: string;
  payment_url?: string;
  amount?: number;
  message?: string;
}

/**
 * Initie un paiement Mobile Money direct (« requesttopay »). Renvoie la
 * reference FeexPay ; le paiement reste PENDING jusqu'a validation du client sur
 * son telephone (confirme via le GET status).
 */
async function requestToPay(
  input: CreateMobileMoneyInput,
): Promise<PaymentResult> {
  const { apiKey, shopId } = getConfig();

  if (input.currency !== "XOF") {
    throw new PaymentProviderError(
      "feexpay",
      `Devise non supportee : ${input.currency}. Seul XOF est accepte.`,
    );
  }

  const channel = CHANNELS[(input.network ?? "").toUpperCase().trim()];
  if (!channel) {
    throw new PaymentProviderError(
      "feexpay",
      `Opérateur non pris en charge : ${input.network}.`,
    );
  }

  const body = {
    shop: shopId,
    amount: Math.round(input.amount),
    phoneNumber: normalizePhone(input.customerPhone, input.countryCode),
    first_name: input.metadata?.first_name || undefined,
    email: input.customerEmail || undefined,
    callback_info: callbackInfo(input),
  };

  const res = await fetch(
    `${baseUrl(apiKey)}/api/transactions/public/requesttopay/${channel}`,
    {
      method: "POST",
      headers: buildHeaders(apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    },
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new PaymentProviderError(
      "feexpay",
      `Echec d'initiation du paiement Mobile Money FeexPay (${res.status}): ${errText}`,
      { statusCode: res.status },
    );
  }

  const json = (await res.json()) as FeexpayCreateResponse;
  const reference = json.reference ?? json.transref;

  if (!reference || (json.status ?? "").toUpperCase() === "FAILED") {
    throw new PaymentProviderError(
      "feexpay",
      json.message ||
        "Reponse FeexPay invalide : reference manquante ou transaction refusee " +
          "(numero ou reseau incorrect).",
    );
  }

  return {
    provider: "feexpay",
    providerPaymentId: reference,
    status: mapFeexpayStatus(json.status ?? "PENDING"),
    amount: Math.round(Number(json.amount ?? input.amount)),
    raw: json,
  };
}

/**
 * Initie un paiement par carte bancaire. Renvoie l'URL de la page de paiement
 * hostee par FeexPay a laquelle rediriger le client.
 */
async function initCardCheckout(
  input: CreatePaymentInput & { firstName?: string; lastName?: string },
): Promise<PaymentResult> {
  const { apiKey, shopId } = getConfig();

  if (input.currency !== "XOF") {
    throw new PaymentProviderError(
      "feexpay",
      `Devise non supportee : ${input.currency}. Seul XOF est accepte.`,
    );
  }

  const siteUrl = (
    process.env.NEXT_PUBLIC_SITE_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    ""
  ).replace(/\/$/, "");

  const body = {
    shop: shopId,
    amount: Math.round(input.amount),
    currency: "XOF",
    first_name: input.firstName || input.metadata?.first_name || "Client",
    last_name: input.lastName || input.metadata?.last_name || "Kaabo",
    email: input.customerEmail || undefined,
    phoneNumber: input.customerPhone ? `+${normalizePhone(input.customerPhone, "BJ")}` : undefined,
    callback_info: callbackInfo(input),
    ...(siteUrl
      ? {
          return_url: input.returnUrl ?? `${siteUrl}/tenant/payments/success`,
          cancel_url: input.cancelUrl ?? `${siteUrl}/tenant/payments/cancel`,
        }
      : {}),
  };

  const res = await fetch(
    `${baseUrl(apiKey)}/api/transactions/public/requesttopay/init`,
    {
      method: "POST",
      headers: buildHeaders(apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    },
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new PaymentProviderError(
      "feexpay",
      `Echec d'initiation du paiement carte FeexPay (${res.status}): ${errText}`,
      { statusCode: res.status },
    );
  }

  const json = (await res.json()) as FeexpayCreateResponse;
  const url = json.payment_url ?? json.url;
  const reference = json.transref ?? json.reference;

  if (!url || !reference) {
    throw new PaymentProviderError(
      "feexpay",
      json.message ||
        "Reponse carte FeexPay invalide : url ou reference manquante.",
    );
  }

  return {
    provider: "feexpay",
    providerPaymentId: reference,
    status: mapFeexpayStatus(json.status ?? "PENDING"),
    amount: Math.round(Number(json.amount ?? input.amount)),
    checkoutUrl: url,
    raw: json,
  };
}

interface FeexpayStatusResponse {
  status?: string;
  amount?: number;
  reference?: string;
  phone_number?: string;
  payer?: { partyId?: string } | null;
}

/**
 * Verifie le statut d'une transaction aupres de FeexPay (source de verite).
 * Utilise pour le polling on-page ET pour re-verifier les webhooks (on ne fait
 * jamais confiance au payload brut du callback).
 */
async function getTransactionStatus(
  reference: string,
): Promise<TransactionStatus> {
  const { apiKey } = getConfig();

  const res = await fetch(
    `${baseUrl(apiKey)}/api/transactions/public/single/status/${encodeURIComponent(reference)}`,
    { method: "GET", headers: buildHeaders(apiKey), signal: AbortSignal.timeout(20_000) },
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new PaymentProviderError(
      "feexpay",
      `Echec de verification du statut FeexPay (${res.status}): ${errText}`,
      { statusCode: res.status },
    );
  }

  const json = (await res.json()) as FeexpayStatusResponse;

  return {
    provider: "feexpay",
    reference,
    status: mapFeexpayStatus(json.status ?? "PENDING"),
    amount: Math.round(Number(json.amount ?? 0)),
    payerPhone: json.phone_number ?? json.payer?.partyId ?? undefined,
    raw: json,
  };
}

export interface FeexpayWebhookHeaders {
  signature?: string | null;
  timestamp?: string | null;
  deliveryId?: string | null;
}

const WEBHOOK_TOLERANCE_S = 300;

/**
 * Vérifie la signature d'un webhook FeexPay (docs.feexpay.me, « Signature des
 * webhooks ») :
 *   x-feexpay-signature: v1=<hex>[,v1=<hex>]   (plusieurs pendant une rotation)
 *   signature = HEX(HMAC_SHA256(secret, "{timestamp}.{delivery-id}.{corps brut}"))
 * Le secret (« fxp_whsec_… ») sert de clé tel quel. Une requête dont
 * l'horodatage s'écarte de plus de 5 minutes est refusée (anti-rejeu).
 *
 * Sans secret configuré, renvoie `true` : la route revérifie de toute façon
 * chaque paiement auprès de FeexPay avant de l'appliquer.
 */
function verifyWebhookSignature(
  rawBody: string,
  headers: FeexpayWebhookHeaders,
  nowMs: number = Date.now(),
): boolean {
  const webhookSecret = process.env.FEEXPAY_WEBHOOK_SECRET;
  if (!webhookSecret) return true;

  const { signature, timestamp, deliveryId } = headers;
  if (!signature || !timestamp || !deliveryId || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE_S) return false;

  const expected = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${deliveryId}.`, "utf8")
    .update(rawBody, "utf8")
    .digest();

  for (const part of signature.split(",")) {
    const [version, value] = part.trim().split("=");
    if (version !== "v1" || !value || !/^[0-9a-f]{64}$/i.test(value)) continue;
    if (timingSafeEqual(expected, Buffer.from(value, "hex"))) return true;
  }
  return false;
}

/**
 * Parse un webhook / callback FeexPay en evenement normalise. Le statut ici est
 * indicatif : la route webhook re-verifie via {@link getTransactionStatus}.
 * Payload typique : `{ reference, status, amount, callback_info, ... }`.
 */
function parseWebhookEvent(body: unknown): WebhookEvent {
  if (!body || typeof body !== "object") {
    throw new PaymentProviderError("feexpay", "Corps de webhook invalide.");
  }
  const payload = body as {
    event?: string;
    status?: string;
    reference?: string;
    transref?: string;
    amount?: number;
    callback_info?: unknown;
    metadata?: unknown;
  };

  const paymentId = payload.reference ?? payload.transref ?? "";
  if (!paymentId) {
    throw new PaymentProviderError(
      "feexpay",
      "Webhook FeexPay sans reference de transaction.",
    );
  }

  return {
    provider: "feexpay",
    type: payload.event ?? "transaction.update",
    paymentId,
    status: mapFeexpayStatus(payload.status ?? "PENDING"),
    amount: typeof payload.amount === "number" ? Math.round(payload.amount) : 0,
    metadata: normalizeProviderMetadata(
      payload.callback_info ?? payload.metadata,
    ),
    raw: body,
  };
}

export const feexpayClient = {
  requestToPay,
  initCardCheckout,
  getTransactionStatus,
  verifyWebhookSignature,
  parseWebhookEvent,
};

export type FeexpayClient = typeof feexpayClient;
