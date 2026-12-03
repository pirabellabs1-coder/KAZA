import "server-only";

import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  AdminUpdateUserAttributesCommand,
  AdminUserGlobalSignOutCommand,
  AssociateSoftwareTokenCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  GetUserCommand,
  GlobalSignOutCommand,
  InitiateAuthCommand,
  RespondToAuthChallengeCommand,
  SetUserMFAPreferenceCommand,
  VerifySoftwareTokenCommand,
  type AuthenticationResultType,
} from "@aws-sdk/client-cognito-identity-provider";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import QRCode from "qrcode";
import { createHmac, randomBytes } from "node:crypto";

import { getPool } from "@/lib/db/pool";

/**
 * Authentification KAZA sur AWS Cognito.
 *
 * Expose la même forme que `supabase.auth` (sous-ensemble utilisé par
 * l'application) pour que les server actions existantes restent inchangées :
 *   getUser, signInWithPassword, signOut, updateUser, resend,
 *   mfa.{getAuthenticatorAssuranceLevel, listFactors, challenge, verify, enroll, unenroll},
 *   admin.{createUser, updateUserById}.
 *
 * Session : 3 cookies httpOnly (ID token, access token, refresh token).
 * Les mots de passe ne transitent que serveur → Cognito (USER_PASSWORD_AUTH).
 * Cognito n'envoie aucun e-mail : la vérification d'adresse et la
 * réinitialisation du mot de passe passent par les codes e-mail de
 * l'application (src/lib/auth/otp.ts + Resend).
 */

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const REGION = process.env.AWS_REGION ?? process.env.COGNITO_REGION ?? "eu-north-1";

function poolId(): string {
  const v = process.env.COGNITO_USER_POOL_ID;
  if (!v) throw new Error("COGNITO_USER_POOL_ID manquant");
  return v;
}
function clientId(): string {
  const v = process.env.COGNITO_CLIENT_ID;
  if (!v) throw new Error("COGNITO_CLIENT_ID manquant");
  return v;
}

export function isAuthConfigured(): boolean {
  return Boolean(process.env.COGNITO_USER_POOL_ID && process.env.COGNITO_CLIENT_ID);
}

const globalForCognito = globalThis as unknown as {
  __kazaCognito?: CognitoIdentityProviderClient;
  __kazaIdVerifier?: ReturnType<typeof CognitoJwtVerifier.create>;
};

function cognito(): CognitoIdentityProviderClient {
  return (globalForCognito.__kazaCognito ??= new CognitoIdentityProviderClient({ region: REGION }));
}

function idVerifier() {
  return (globalForCognito.__kazaIdVerifier ??= CognitoJwtVerifier.create({
    userPoolId: poolId(),
    tokenUse: "id",
    clientId: clientId(),
  }));
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export const COOKIE_ID = "kaza-id";
export const COOKIE_ACCESS = "kaza-access";
export const COOKIE_REFRESH = "kaza-refresh";
export const COOKIE_MFA = "kaza-mfa";
const SESSION_COOKIES = [COOKIE_ID, COOKIE_ACCESS, COOKIE_REFRESH, COOKIE_MFA];

export interface CookieOptions {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "lax" | "strict" | "none";
  path?: string;
  maxAge?: number;
}

/** Abstraction commune à next/headers cookies(), NextRequest et NextResponse. */
export interface CookieAdapter {
  get(name: string): string | undefined;
  set(name: string, value: string, options: CookieOptions): void;
  delete(name: string): void;
}

function cookieOptions(maxAge: number): CookieOptions {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  };
}

const REFRESH_MAX_AGE = 60 * 60 * 24 * 30; // 30 jours (= validité du refresh token Cognito)

function storeTokens(cookies: CookieAdapter, r: AuthenticationResultType, keepRefresh?: string) {
  const ttl = r.ExpiresIn ?? 3600;
  if (r.IdToken) cookies.set(COOKIE_ID, r.IdToken, cookieOptions(ttl));
  if (r.AccessToken) cookies.set(COOKIE_ACCESS, r.AccessToken, cookieOptions(ttl));
  const refresh = r.RefreshToken ?? keepRefresh;
  if (refresh) cookies.set(COOKIE_REFRESH, refresh, cookieOptions(REFRESH_MAX_AGE));
  cookies.delete(COOKIE_MFA);
}

function clearSession(cookies: CookieAdapter) {
  for (const name of SESSION_COOKIES) cookies.delete(name);
}

// ---------------------------------------------------------------------------
// Utilisateur (forme compatible Supabase User)
// ---------------------------------------------------------------------------

export interface AuthUser {
  id: string;
  email: string | undefined;
  email_confirmed_at: string | null;
  phone: string | null;
  user_metadata: { role?: string; first_name?: string; last_name?: string };
  app_metadata: Record<string, unknown>;
  aud: "authenticated";
  created_at: string;
}

interface IdClaims {
  sub: string;
  email?: string;
  email_verified?: boolean | string;
  given_name?: string;
  family_name?: string;
  "custom:role"?: string;
  auth_time?: number;
  iat?: number;
}

function userFromClaims(c: IdClaims): AuthUser {
  const verified = c.email_verified === true || c.email_verified === "true";
  const at = new Date(((c.auth_time ?? c.iat ?? 0) as number) * 1000).toISOString();
  return {
    id: c.sub,
    email: c.email,
    email_confirmed_at: verified ? at : null,
    phone: null,
    user_metadata: {
      role: c["custom:role"],
      first_name: c.given_name,
      last_name: c.family_name,
    },
    app_metadata: {},
    aud: "authenticated",
    created_at: at,
  };
}

export interface AuthError {
  message: string;
  status?: number;
  code?: string;
}

function toAuthError(err: unknown): AuthError {
  const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const name = e?.name ?? "";
  let message = e?.message ?? String(err);
  if (name === "NotAuthorizedException" || name === "UserNotFoundException") {
    message = /disabled/i.test(message) ? "Ce compte est suspendu." : "Invalid login credentials";
  } else if (name === "UsernameExistsException") {
    message = "User already registered";
  } else if (name === "InvalidPasswordException") {
    message = "Mot de passe trop faible (8 caractères minimum).";
  } else if (name === "CodeMismatchException" || name === "EnableSoftwareTokenMFAException") {
    message = "Code incorrect ou expiré.";
  } else if (name === "TooManyRequestsException" || name === "LimitExceededException") {
    message = "Trop de tentatives. Réessayez dans quelques minutes.";
  }
  return { message, status: e?.$metadata?.httpStatusCode, code: name || undefined };
}

// ---------------------------------------------------------------------------
// Bannissement : vérifié à chaque résolution de session (cache 30 s)
// ---------------------------------------------------------------------------

const bannedCache = new Map<string, { banned: boolean; at: number }>();

async function isBanned(userId: string): Promise<boolean> {
  const hit = bannedCache.get(userId);
  if (hit && Date.now() - hit.at < 30_000) return hit.banned;
  try {
    const res = await getPool().query<{ banned: boolean }>(
      `SELECT (banned_until IS NOT NULL AND banned_until > NOW()) AS banned FROM auth.users WHERE id = $1`,
      [userId],
    );
    const banned = Boolean(res.rows[0]?.banned);
    bannedCache.set(userId, { banned, at: Date.now() });
    if (bannedCache.size > 5000) bannedCache.clear();
    return banned;
  } catch {
    return false; // base indisponible : ne pas déconnecter tout le monde
  }
}

/** À appeler après un (dé)bannissement pour un effet immédiat sur ce process. */
export function forgetBanCache(userId: string) {
  bannedCache.delete(userId);
}

// ---------------------------------------------------------------------------
// Façade auth (session utilisateur)
// ---------------------------------------------------------------------------

interface MfaPending {
  session: string;
  username: string;
}

export class CognitoAuth {
  /** Session ouverte pendant cette requête (les cookies posés ne sont pas relisibles partout). */
  private fresh: { idToken?: string; accessToken?: string } = {};
  private cachedUser: AuthUser | null | undefined;
  /** Défi MFA ouvert pendant cette requête (le cookie posé n'est pas toujours relisible). */
  private pendingMfa: string | undefined;

  private mfaPending(): string | undefined {
    if (this.fresh.idToken) return undefined;
    return this.pendingMfa ?? (this.idToken() ? undefined : this.cookies.get(COOKIE_MFA));
  }

  constructor(private readonly cookies: CookieAdapter) {}

  private idToken(): string | undefined {
    return this.fresh.idToken ?? this.cookies.get(COOKIE_ID);
  }
  private accessToken(): string | undefined {
    return this.fresh.accessToken ?? this.cookies.get(COOKIE_ACCESS);
  }

  private remember(r: AuthenticationResultType, keepRefresh?: string) {
    this.fresh = { idToken: r.IdToken, accessToken: r.AccessToken };
    this.cachedUser = undefined;
    try {
      storeTokens(this.cookies, r, keepRefresh);
    } catch {
      // Server Component : cookies en lecture seule (le proxy a déjà rafraîchi).
    }
  }

  /**
   * Ouvre une session pour un utilisateur dont l'identité vient d'être
   * vérifiée par Google (authentification personnalisée Cognito : preuve HMAC
   * contrôlée par la Lambda « google-link »). Le mot de passe éventuel du
   * compte n'est ni lu ni modifié.
   */
  async signInWithGoogleProof(userId: string): Promise<{ ok: boolean; error?: string }> {
    const secret = process.env.GOOGLE_LINK_SECRET;
    if (!secret) return { ok: false, error: "GOOGLE_LINK_SECRET manquant" };
    try {
      const start = await cognito().send(
        new InitiateAuthCommand({
          ClientId: clientId(),
          AuthFlow: "CUSTOM_AUTH",
          AuthParameters: { USERNAME: userId },
        }),
      );
      if (start.ChallengeName !== "CUSTOM_CHALLENGE" || !start.Session) {
        return { ok: false, error: "Défi inattendu" };
      }
      const ts = Math.floor(Date.now() / 1000).toString();
      const mac = createHmac("sha256", secret).update(`${userId}.${ts}`).digest("hex");
      const done = await cognito().send(
        new RespondToAuthChallengeCommand({
          ClientId: clientId(),
          ChallengeName: "CUSTOM_CHALLENGE",
          Session: start.Session,
          ChallengeResponses: { USERNAME: userId, ANSWER: `${ts}.${mac}` },
        }),
      );
      if (!done.AuthenticationResult) return { ok: false, error: "Session non émise" };
      this.pendingMfa = undefined;
      this.remember(done.AuthenticationResult);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: toAuthError(err).message };
    }
  }

  /** Rafraîchit les jetons via le refresh token. Renvoie false si impossible. */
  async refresh(): Promise<boolean> {
    const refresh = this.cookies.get(COOKIE_REFRESH);
    if (!refresh || !isAuthConfigured()) return false;
    try {
      const res = await cognito().send(
        new InitiateAuthCommand({
          ClientId: clientId(),
          AuthFlow: "REFRESH_TOKEN_AUTH",
          AuthParameters: { REFRESH_TOKEN: refresh },
        }),
      );
      if (!res.AuthenticationResult) return false;
      this.remember(res.AuthenticationResult, refresh);
      return true;
    } catch (err) {
      // Seul un refus explicite de Cognito (jeton révoqué/expiré) ferme la
      // session ; une erreur passagère (réseau, throttling) la conserve.
      if ((err as { name?: string })?.name === "NotAuthorizedException") {
        try {
          clearSession(this.cookies);
        } catch {
          /* lecture seule */
        }
      }
      return false;
    }
  }

  private userPromise: Promise<AuthUser | null> | null = null;

  /**
   * Utilisateur courant (ID token vérifié, rafraîchi si expiré). Les appels
   * concurrents partagent la même résolution. Un compte banni est rejeté
   * immédiatement, sans attendre l'expiration de son jeton.
   */
  async currentUser(): Promise<AuthUser | null> {
    if (this.cachedUser !== undefined) return this.cachedUser;
    this.userPromise ??= this.resolveUser().then(async (u) => {
      if (u && (await isBanned(u.id))) return null;
      return u;
    });
    const user = await this.userPromise;
    this.userPromise = null;
    return (this.cachedUser = user);
  }

  private async resolveUser(): Promise<AuthUser | null> {
    if (!isAuthConfigured()) return null;

    const token = this.idToken();
    if (token) {
      try {
        const claims = (await idVerifier().verify(token)) as unknown as IdClaims;
        return userFromClaims(claims);
      } catch {
        /* expiré ou invalide → tentative de refresh */
      }
    }
    if (await this.refresh()) {
      const t = this.idToken();
      if (t) {
        try {
          const claims = (await idVerifier().verify(t)) as unknown as IdClaims;
          return userFromClaims(claims);
        } catch {
          /* ignore */
        }
      }
    }
    return null;
  }

  /** Indique si l'ID token expire dans moins de `seconds` (utilisé par le proxy). */
  needsRefresh(seconds = 300): boolean {
    const token = this.idToken();
    if (!token) return Boolean(this.cookies.get(COOKIE_REFRESH));
    try {
      const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { exp?: number };
      return !payload.exp || payload.exp * 1000 - Date.now() < seconds * 1000;
    } catch {
      return true;
    }
  }

  // -- API compatible supabase.auth ------------------------------------------

  async getUser(): Promise<{ data: { user: AuthUser | null }; error: AuthError | null }> {
    const user = await this.currentUser();
    return { data: { user }, error: user ? null : { message: "Auth session missing!", status: 401 } };
  }

  async getSession() {
    const user = await this.currentUser();
    return {
      data: { session: user ? { user, access_token: this.accessToken() ?? "" } : null },
      error: null as AuthError | null,
    };
  }

  async signInWithPassword(creds: { email: string; password: string }) {
    try {
      const username = creds.email.trim().toLowerCase();
      const res = await cognito().send(
        new InitiateAuthCommand({
          ClientId: clientId(),
          AuthFlow: "USER_PASSWORD_AUTH",
          AuthParameters: { USERNAME: username, PASSWORD: creds.password },
        }),
      );
      if (res.ChallengeName === "SOFTWARE_TOKEN_MFA" && res.Session) {
        const pending: MfaPending = { session: res.Session, username };
        clearSession(this.cookies);
        this.fresh = {};
        this.cachedUser = null;
        this.pendingMfa = JSON.stringify(pending);
        this.cookies.set(COOKIE_MFA, this.pendingMfa, cookieOptions(180));
        return { data: { user: null, session: null }, error: null };
      }
      if (!res.AuthenticationResult) {
        return { data: { user: null, session: null }, error: { message: `Étape de connexion non gérée : ${res.ChallengeName}` } };
      }
      this.remember(res.AuthenticationResult);
      const user = await this.currentUser();
      return { data: { user, session: user ? { user } : null }, error: null };
    } catch (err) {
      return { data: { user: null, session: null }, error: toAuthError(err) };
    }
  }

  async signOut() {
    const access = this.accessToken();
    if (access) {
      try {
        await cognito().send(new GlobalSignOutCommand({ AccessToken: access }));
      } catch {
        /* jeton déjà expiré : on efface quand même */
      }
    }
    clearSession(this.cookies);
    this.fresh = {};
    this.cachedUser = null;
    return { error: null as AuthError | null };
  }

  async updateUser(attrs: { password?: string; currentPassword?: string }) {
    if (!attrs.password) return { data: { user: await this.currentUser() }, error: null };
    const access = this.accessToken();
    const user = await this.currentUser();
    if (!access || !user) return { data: { user: null }, error: { message: "Auth session missing!", status: 401 } };
    try {
      if (!attrs.currentPassword) {
        return { data: { user: null }, error: { message: "Mot de passe actuel requis." } };
      }
      // Cognito vérifie l'ancien mot de passe avant d'accepter le nouveau.
      await cognito().send(
        new ChangePasswordCommand({
          AccessToken: access,
          PreviousPassword: attrs.currentPassword,
          ProposedPassword: attrs.password,
        }),
      );
      return { data: { user }, error: null };
    } catch (err) {
      return { data: { user: null }, error: toAuthError(err) };
    }
  }

  /** L'e-mail est vérifié à l'inscription (code applicatif) : rien à renvoyer. */
  async resend(_params: { type: string; email: string }) {
    return { data: {}, error: null as AuthError | null };
  }

  // -- MFA (TOTP) --------------------------------------------------------------

  readonly mfa = {
    getAuthenticatorAssuranceLevel: async () => {
      if (this.mfaPending()) {
        return { data: { currentLevel: "aal1", nextLevel: "aal2" }, error: null };
      }
      return { data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null };
    },

    listFactors: async () => {
      // Connexion en attente du 2e facteur : un facteur TOTP « virtuel ».
      if (this.mfaPending()) {
        const f = { id: "totp", factor_type: "totp", status: "verified", friendly_name: "TOTP" };
        return { data: { totp: [f], all: [f] }, error: null };
      }
      const access = this.accessToken();
      if (!access) return { data: { totp: [], all: [] }, error: { message: "Auth session missing!" } };
      try {
        const res = await cognito().send(new GetUserCommand({ AccessToken: access }));
        const enabled = (res.UserMFASettingList ?? []).includes("SOFTWARE_TOKEN_MFA");
        const f = { id: "totp", factor_type: "totp", status: "verified", friendly_name: "TOTP" };
        return { data: { totp: enabled ? [f] : [], all: enabled ? [f] : [] }, error: null };
      } catch (err) {
        return { data: { totp: [], all: [] }, error: toAuthError(err) };
      }
    },

    challenge: async (_p: { factorId: string }) => ({ data: { id: "challenge" }, error: null as AuthError | null }),

    /**
     * - Connexion en attente : répond au défi SOFTWARE_TOKEN_MFA et ouvre la session.
     * - Activation (après enroll) : vérifie le code puis active le TOTP.
     */
    verify: async (p: { factorId: string; challengeId: string; code: string }) => {
      const pendingRaw = this.mfaPending();
      try {
        if (pendingRaw) {
          const pending = JSON.parse(pendingRaw) as MfaPending;
          const res = await cognito().send(
            new RespondToAuthChallengeCommand({
              ClientId: clientId(),
              ChallengeName: "SOFTWARE_TOKEN_MFA",
              Session: pending.session,
              ChallengeResponses: { USERNAME: pending.username, SOFTWARE_TOKEN_MFA_CODE: p.code },
            }),
          );
          if (!res.AuthenticationResult) return { data: null, error: { message: "Code incorrect ou expiré." } };
          this.pendingMfa = undefined;
          this.remember(res.AuthenticationResult);
          return { data: {}, error: null };
        }
        const access = this.accessToken();
        if (!access) return { data: null, error: { message: "Auth session missing!" } };
        const v = await cognito().send(
          new VerifySoftwareTokenCommand({ AccessToken: access, UserCode: p.code, FriendlyDeviceName: "KAZA" }),
        );
        if (v.Status !== "SUCCESS") return { data: null, error: { message: "Code incorrect ou expiré." } };
        await cognito().send(
          new SetUserMFAPreferenceCommand({
            AccessToken: access,
            SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
          }),
        );
        return { data: {}, error: null };
      } catch (err) {
        return { data: null, error: toAuthError(err) };
      }
    },

    enroll: async (p: { factorType: "totp"; friendlyName?: string; issuer?: string }) => {
      const access = this.accessToken();
      const user = await this.currentUser();
      if (!access || !user) return { data: null, error: { message: "Auth session missing!" } };
      try {
        const res = await cognito().send(new AssociateSoftwareTokenCommand({ AccessToken: access }));
        const secret = res.SecretCode ?? "";
        const issuer = p.issuer ?? "KAZA";
        const label = encodeURIComponent(`${issuer}:${user.email ?? user.id}`);
        const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
        const svg = await QRCode.toString(uri, { type: "svg", margin: 1 });
        return {
          data: {
            id: "totp",
            type: "totp",
            totp: {
              qr_code: `data:image/svg+xml;utf-8,${encodeURIComponent(svg)}`,
              secret,
              uri,
            },
          },
          error: null,
        };
      } catch (err) {
        return { data: null, error: toAuthError(err) };
      }
    },

    /**
     * Désactive le TOTP après RÉ-AUTHENTIFICATION complète (mot de passe +
     * code actuel) : un cookie de session volé ne suffit pas.
     */
    unenroll: async (p: { factorId: string; password?: string; code?: string }) => {
      const access = this.accessToken();
      const user = await this.currentUser();
      if (!access || !user?.email) return { data: null, error: { message: "Auth session missing!" } };
      if (!p.password || !p.code || !/^\d{6}$/.test(p.code)) {
        return { data: null, error: { message: "Mot de passe et code à 6 chiffres requis." } };
      }
      try {
        const init = await cognito().send(
          new InitiateAuthCommand({
            ClientId: clientId(),
            AuthFlow: "USER_PASSWORD_AUTH",
            AuthParameters: { USERNAME: user.email, PASSWORD: p.password },
          }),
        );
        if (init.ChallengeName !== "SOFTWARE_TOKEN_MFA" || !init.Session) {
          return { data: null, error: { message: "La double authentification n'est pas active." } };
        }
        await cognito().send(
          new RespondToAuthChallengeCommand({
            ClientId: clientId(),
            ChallengeName: "SOFTWARE_TOKEN_MFA",
            Session: init.Session,
            ChallengeResponses: { USERNAME: user.email, SOFTWARE_TOKEN_MFA_CODE: p.code },
          }),
        );
      } catch (err) {
        return { data: null, error: toAuthError(err) };
      }
      try {
        await cognito().send(
          new SetUserMFAPreferenceCommand({
            AccessToken: access,
            SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
          }),
        );
        return { data: {}, error: null };
      } catch (err) {
        return { data: null, error: toAuthError(err) };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Façade admin (équivalent supabase.auth.admin, réservée au serveur)
// ---------------------------------------------------------------------------

interface CreateUserParams {
  email: string;
  password: string;
  email_confirm?: boolean;
  user_metadata?: Record<string, unknown>;
}

interface UpdateUserParams {
  password?: string;
  ban_duration?: string;
  user_metadata?: Record<string, unknown>;
  email_confirm?: boolean;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

export const cognitoAdmin = {
  /**
   * Crée l'utilisateur Cognito (sans e-mail Cognito), fixe son mot de passe
   * définitif puis insère la ligne miroir auth.users — le trigger existant
   * handle_new_user crée alors public.users avec le même id (= sub Cognito).
   */
  async createUser(p: CreateUserParams) {
    const email = p.email.trim().toLowerCase();
    const meta = p.user_metadata ?? {};
    const attrs = [
      { Name: "email", Value: email },
      { Name: "email_verified", Value: p.email_confirm === false ? "false" : "true" },
    ];
    const first = str(meta.first_name);
    const last = str(meta.last_name);
    const role = str(meta.role);
    if (first) attrs.push({ Name: "given_name", Value: first });
    if (last) attrs.push({ Name: "family_name", Value: last });
    if (role) attrs.push({ Name: "custom:role", Value: role });

    let sub: string | undefined;
    try {
      const res = await cognito().send(
        new AdminCreateUserCommand({
          UserPoolId: poolId(),
          Username: email,
          UserAttributes: attrs,
          MessageAction: "SUPPRESS",
        }),
      );
      sub = res.User?.Attributes?.find((a) => a.Name === "sub")?.Value ?? res.User?.Username;
      if (!sub) throw new Error("Identifiant Cognito introuvable après création");

      await cognito().send(
        new AdminSetUserPasswordCommand({
          UserPoolId: poolId(),
          Username: sub,
          Password: p.password,
          Permanent: true,
        }),
      );

      await getPool().query(
        `INSERT INTO auth.users (id, email, phone, raw_user_meta_data, email_confirmed_at)
         VALUES ($1, $2, $3, $4::jsonb, CASE WHEN $5 THEN NOW() ELSE NULL END)`,
        [sub, email, str(meta.phone) ?? null, JSON.stringify(meta), p.email_confirm !== false],
      );

      const user: AuthUser = {
        id: sub,
        email,
        email_confirmed_at: p.email_confirm === false ? null : new Date().toISOString(),
        phone: str(meta.phone) ?? null,
        user_metadata: { role, first_name: first, last_name: last },
        app_metadata: {},
        aud: "authenticated",
        created_at: new Date().toISOString(),
      };
      return { data: { user }, error: null };
    } catch (err) {
      // Pas de compte Cognito orphelin si la base a refusé l'insertion.
      if (sub) {
        await cognito()
          .send(new AdminDeleteUserCommand({ UserPoolId: poolId(), Username: sub }))
          .catch(() => {});
      }
      return { data: { user: null }, error: toAuthError(err) };
    }
  },

  async updateUserById(id: string, p: UpdateUserParams) {
    try {
      if (p.password) {
        await cognito().send(
          new AdminSetUserPasswordCommand({ UserPoolId: poolId(), Username: id, Password: p.password, Permanent: true }),
        );
      }
      if (p.ban_duration !== undefined) {
        const banned = p.ban_duration !== "none";
        if (banned) {
          await cognito().send(new AdminDisableUserCommand({ UserPoolId: poolId(), Username: id }));
          await cognito().send(new AdminUserGlobalSignOutCommand({ UserPoolId: poolId(), Username: id }));
        } else {
          await cognito().send(new AdminEnableUserCommand({ UserPoolId: poolId(), Username: id }));
        }
        await getPool().query(
          `UPDATE auth.users SET banned_until = CASE WHEN $2 THEN 'infinity'::timestamptz ELSE NULL END, updated_at = NOW() WHERE id = $1`,
          [id, banned],
        );
        forgetBanCache(id);
      }
      if (p.user_metadata) {
        const attrs: { Name: string; Value: string }[] = [];
        const role = str(p.user_metadata.role);
        const first = str(p.user_metadata.first_name);
        const last = str(p.user_metadata.last_name);
        if (role) attrs.push({ Name: "custom:role", Value: role });
        if (first) attrs.push({ Name: "given_name", Value: first });
        if (last) attrs.push({ Name: "family_name", Value: last });
        if (attrs.length) {
          await cognito().send(
            new AdminUpdateUserAttributesCommand({ UserPoolId: poolId(), Username: id, UserAttributes: attrs }),
          );
        }
        await getPool().query(
          `UPDATE auth.users SET raw_user_meta_data = raw_user_meta_data || $2::jsonb, updated_at = NOW() WHERE id = $1`,
          [id, JSON.stringify(p.user_metadata)],
        );
      }
      return { data: { user: { id } }, error: null };
    } catch (err) {
      return { data: { user: null }, error: toAuthError(err) };
    }
  },

  /**
   * Compte Cognito pour une première connexion Google (aucun compte Kaabo
   * existant) : e-mail vérifié par Google, mot de passe aléatoire jamais
   * communiqué. Renvoie l'identifiant (sub). Idempotent : si l'utilisateur
   * Cognito existe déjà (inscription Google interrompue), renvoie son sub.
   */
  async createGoogleUser(p: { email: string; firstName: string; lastName: string }): Promise<string | null> {
    const email = p.email.trim().toLowerCase();
    const attrs = [
      { Name: "email", Value: email },
      { Name: "email_verified", Value: "true" },
    ];
    if (p.firstName) attrs.push({ Name: "given_name", Value: p.firstName });
    if (p.lastName) attrs.push({ Name: "family_name", Value: p.lastName });
    try {
      const res = await cognito().send(
        new AdminCreateUserCommand({ UserPoolId: poolId(), Username: email, UserAttributes: attrs, MessageAction: "SUPPRESS" }),
      );
      const sub = res.User?.Attributes?.find((a) => a.Name === "sub")?.Value ?? res.User?.Username;
      if (!sub) return null;
      await cognito().send(
        new AdminSetUserPasswordCommand({
          UserPoolId: poolId(),
          Username: sub,
          Password: `${randomBytes(24).toString("base64url")}!aA1`,
          Permanent: true,
        }),
      );
      return sub;
    } catch (err) {
      if ((err as { name?: string }).name === "UsernameExistsException") {
        const existing = await cognito().send(new AdminGetUserCommand({ UserPoolId: poolId(), Username: email }));
        return existing.UserAttributes?.find((a) => a.Name === "sub")?.Value ?? null;
      }
      console.error("[auth] création compte Google:", (err as Error).message);
      return null;
    }
  },

  /** Révoque toutes les sessions ouvertes d'un utilisateur (refresh tokens). */
  async globalSignOut(id: string) {
    await cognito()
      .send(new AdminUserGlobalSignOutCommand({ UserPoolId: poolId(), Username: id }))
      .catch(() => {});
  },

  async deleteUser(id: string) {
    try {
      await cognito().send(new AdminDeleteUserCommand({ UserPoolId: poolId(), Username: id }));
      return { data: {}, error: null };
    } catch (err) {
      return { data: null, error: toAuthError(err) };
    }
  },
};
