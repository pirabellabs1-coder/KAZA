import { type NextRequest, NextResponse } from "next/server";

import { CognitoAuth, type CookieAdapter, type CookieOptions } from "@/lib/auth/cognito";
import { createAdminClient } from "@/lib/db/admin";

/**
 * Proxy Next.js 16 (ex-middleware, runtime Node.js) :
 *   1. rafraîchit la session Cognito (jetons proches de l'expiration) ;
 *   2. applique le mode maintenance ;
 *   3. protège les espaces connectés et contrôle les rôles (RBAC).
 */

type Role = "OWNER" | "TENANT" | "STUDENT" | "AGENCY" | "BUYER" | "DEVELOPER" | "ADMIN";

/**
 * Routes nécessitant uniquement une authentification (toutes rôles confondus).
 */
const protectedPrefixes = [
  "/owner",
  "/tenant",
  "/student",
  "/agency",
  "/admin",
  "/dashboard",
  "/profile",
  "/settings",
  "/messages",
  // Espace acheteur (offres d'achat) — accessible à tout utilisateur connecté,
  // sans restriction de rôle (pas d'entrée dans ROLE_RULES).
  "/buyer",
  // Pages (dashboard) accessibles à tout utilisateur connecté (pas de
  // restriction de rôle) : garde autoritaire (307 → /login) en plus de
  // l'auto-protection de chaque page.
  "/contracts",
  "/notifications",
  "/verify-identity",
  "/achievements",
  "/points",
  "/referral",
  "/reports",
  "/surveys",
  "/membre-plus",
];

/**
 * Contrôle d'accès par rôle. La clé est un préfixe de chemin,
 * la valeur est la liste des rôles autorisés à l'atteindre.
 */
const ROLE_RULES: Record<string, Role[]> = {
  // Une agence gère un portefeuille de biens : mêmes droits qu'un propriétaire.
  "/owner": ["OWNER", "AGENCY", "ADMIN"],
  // Un étudiant peut aussi louer un logement classique ; un acheteur réutilise
  // les pages conso partagées (favoris, visites, portefeuille).
  "/tenant": ["TENANT", "STUDENT", "BUYER", "ADMIN"],
  "/student": ["STUDENT", "ADMIN"],
  "/agency": ["AGENCY", "ADMIN"],
  "/admin": ["ADMIN"],
};

/**
 * Caches mémoire côté serveur (jamais de cookie : un cookie peut être forgé
 * par le client). Rôle : 60 s par utilisateur ; maintenance : 30 s.
 */
const ROLE_TTL_MS = 60_000;
const roleCache = new Map<string, { role: Role | null; at: number }>();
const MAINT_TTL_MS = 30_000;
let maintCache: { on: boolean | null; at: number } | null = null;

function isProtectedRoute(pathname: string): boolean {
  return protectedPrefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/** Lit `maintenanceMode` dans platform_settings (cache 30 s). null si indéterminable. */
async function fetchMaintenanceMode(): Promise<boolean | null> {
  if (maintCache && Date.now() - maintCache.at < MAINT_TTL_MS) return maintCache.on;
  if (!process.env.DATABASE_URL) return null;
  let on: boolean | null = null;
  try {
    const { data, error } = await createAdminClient()
      .from("platform_settings")
      .select("value")
      .eq("key", "maintenance")
      .maybeSingle();
    if (!error) {
      const value = (data?.value ?? {}) as { maintenanceMode?: boolean };
      on = Boolean(value.maintenanceMode);
    }
  } catch {
    on = null;
  }
  maintCache = { on, at: Date.now() };
  return on;
}

// Chemins toujours accessibles même en maintenance.
function isMaintenanceExempt(pathname: string): boolean {
  return (
    pathname === "/maintenance" ||
    pathname.startsWith("/admin") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/_next") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js"
  );
}

function matchedRule(pathname: string): Role[] | null {
  for (const [prefix, allowed] of Object.entries(ROLE_RULES)) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return allowed;
    }
  }
  return null;
}

function isRole(value: unknown): value is Role {
  return (
    value === "OWNER" ||
    value === "TENANT" ||
    value === "STUDENT" ||
    value === "AGENCY" ||
    value === "BUYER" ||
    value === "DEVELOPER" ||
    value === "ADMIN"
  );
}

/**
 * Rôle d'un utilisateur : public.users fait foi (une rétrogradation prend
 * effet en ≤ 60 s grâce au cache mémoire). Le claim `custom:role` du jeton
 * Cognito (signé) ne sert que de repli si la base est indisponible.
 */
async function resolveUserRole(userId: string, tokenRole: unknown): Promise<Role | null> {
  const hit = roleCache.get(userId);
  if (hit && Date.now() - hit.at < ROLE_TTL_MS) return hit.role;
  const fallback = isRole(tokenRole) ? tokenRole : null;
  if (!process.env.DATABASE_URL) return fallback;

  try {
    const { data, error } = await createAdminClient()
      .from("users")
      .select("role")
      .eq("id", userId)
      .maybeSingle();
    if (error) return fallback;
    const role = data && isRole(data.role) ? data.role : null;
    roleCache.set(userId, { role, at: Date.now() });
    if (roleCache.size > 5000) roleCache.clear();
    return role;
  } catch {
    return fallback;
  }
}

interface CookieWrite {
  name: string;
  value: string | null; // null = suppression
  options?: CookieOptions;
}

/**
 * Adresse secrète du portail de connexion administrateur (variable
 * ADMIN_PORTAL_PATH, ex. « /console-<jeton> »). Sans elle, le portail n'est
 * servi qu'en développement local.
 */
function adminPortalPath(): string | null {
  const raw = (process.env.ADMIN_PORTAL_PATH ?? "").trim();
  if (!/^\/console-[A-Za-z0-9_-]{24,}$/.test(raw)) return null;
  return raw;
}

function isAdminArea(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // ---------------------------------------------------------------------------
  // 0. Portail administrateur : seule l'adresse secrète affiche la page de
  //    connexion ; l'adresse connue (/admin-login) répond « introuvable ».
  // ---------------------------------------------------------------------------
  const portal = adminPortalPath();
  const notFound = () => NextResponse.rewrite(new URL("/__introuvable", request.url));
  if (portal && pathname === portal) {
    return NextResponse.rewrite(new URL("/admin-login", request.url));
  }
  if (pathname === "/admin-login" || pathname.startsWith("/admin-login/")) {
    if (portal || process.env.NODE_ENV === "production") return notFound();
  }

  // ---------------------------------------------------------------------------
  // 1. Session Cognito : rafraîchissement transparent.
  // Les cookies réécrits sont propagés à la requête (pour les Server
  // Components en aval) ET à la réponse (pour le navigateur).
  // ---------------------------------------------------------------------------
  const writes: CookieWrite[] = [];
  const adapter: CookieAdapter = {
    get: (name) => request.cookies.get(name)?.value,
    set: (name, value, options) => {
      writes.push({ name, value, options });
      request.cookies.set(name, value);
    },
    delete: (name) => {
      writes.push({ name, value: null });
      request.cookies.delete(name);
    },
  };
  const auth = new CognitoAuth(adapter);
  if (auth.needsRefresh()) {
    await auth.refresh();
  }
  // Résout la session AVANT de construire la réponse : un éventuel refresh
  // tardif doit lui aussi atteindre le navigateur et les Server Components.
  const user = await auth.currentUser();

  const applyWrites = (res: NextResponse) => {
    for (const w of writes) {
      if (w.value === null) res.cookies.delete(w.name);
      else res.cookies.set(w.name, w.value, w.options);
    }
    return res;
  };

  const response = applyWrites(NextResponse.next({ request }));
  const redirect = (url: URL) => applyWrites(NextResponse.redirect(url));

  // Anciens cookies de cache (remplacés par des caches serveur) : nettoyage.
  for (const legacy of ["kaza-role", "kaza-maint"]) {
    if (request.cookies.get(legacy)) response.cookies.delete(legacy);
  }

  // ---------------------------------------------------------------------------
  // 2. Mode maintenance (admins et chemins exemptés passent).
  // ---------------------------------------------------------------------------
  if (!isMaintenanceExempt(pathname)) {
    const maintenanceOn = await fetchMaintenanceMode();
    if (maintenanceOn) {
      const isAdmin = user
        ? (await resolveUserRole(user.id, user.user_metadata?.role)) === "ADMIN"
        : false;
      if (!isAdmin) {
        return redirect(new URL("/maintenance", request.url));
      }
    }
  }

  if (!isProtectedRoute(pathname)) {
    return response;
  }

  // Espace d'administration : invisible pour tout visiteur qui n'est pas
  // administrateur (404, pas de redirection qui révélerait son existence).
  if (isAdminArea(pathname)) {
    const isAdmin = user ? (await resolveUserRole(user.id, user.user_metadata?.role)) === "ADMIN" : false;
    if (!isAdmin) return applyWrites(notFound());
  }

  // ---------------------------------------------------------------------------
  // 3. Authentification obligatoire.
  // ---------------------------------------------------------------------------
  if (!user) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    return redirect(loginUrl);
  }

  // ---------------------------------------------------------------------------
  // 4. Contrôle de rôle si la route est rattachée à une règle.
  // ---------------------------------------------------------------------------
  // Profil Kaabo requis : un compte Google neuf doit d'abord choisir son profil.
  const role = await resolveUserRole(user.id, user.user_metadata?.role);
  if (!role) {
    return redirect(new URL("/auth/choose-role", request.url));
  }

  const allowedRoles = matchedRule(pathname);
  if (allowedRoles) {
    if (!allowedRoles.includes(role)) {
      const url = new URL("/dashboard", request.url);
      url.searchParams.set(
        "erreur",
        "Accès refusé : vous n'avez pas les droits pour cette section.",
      );
      return redirect(url);
    }
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Toutes les routes sauf :
     * - _next/static, _next/image, favicon.ico
     * - les images et autres fichiers statiques
     */
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
