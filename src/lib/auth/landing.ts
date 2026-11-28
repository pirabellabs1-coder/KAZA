/**
 * Page d'arrivée après inscription / connexion : la « Vue d'ensemble » de
 * chaque espace (mêmes cibles que le lien du menu latéral, sidebar.tsx).
 */
export const ROLE_LANDING: Record<string, string> = {
  OWNER: "/dashboard",
  TENANT: "/dashboard",
  STUDENT: "/dashboard",
  AGENCY: "/agency",
  BUYER: "/buyer",
  DEVELOPER: "/developers",
  ADMIN: "/admin",
};

/** Profils proposés à l'inscription (jamais ADMIN ni DEVELOPER). */
export const SIGNUP_ROLES = ["TENANT", "OWNER", "STUDENT", "BUYER", "AGENCY"] as const;
export type SignupRole = (typeof SIGNUP_ROLES)[number];

export function landingFor(role: string | null | undefined): string {
  return (role && ROLE_LANDING[role]) || "/dashboard";
}
