/* eslint-disable @typescript-eslint/no-explicit-any -- compatibilité supabase-js : les lignes ne sont pas typées par schéma (comme le client non typé d'origine). */
/**
 * Types du client de données KAZA (AWS : RDS + Cognito + S3).
 *
 * `SupabaseClient` est conservé comme alias pour les nombreux fichiers qui
 * typaient leurs paramètres avec le type de supabase-js : ils pointent
 * désormais vers ce module, sans changement de code.
 */
import type { CognitoAuth, cognitoAdmin } from "@/lib/auth/cognito";

import type { QueryBuilder, RpcBuilder } from "./query-builder";
import type { Storage } from "./storage";

export type { DbError, DbResponse } from "./query-builder";

export type DbAuth = CognitoAuth & { admin: typeof cognitoAdmin };

export interface DbClient {
  from<T = any>(table: string): QueryBuilder<T>;
  rpc<T = any>(fn: string, args?: Record<string, unknown>): RpcBuilder<T>;
  auth: DbAuth;
  storage: Storage;
}

/** Alias de compatibilité (anciens imports `@supabase/supabase-js`). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export type SupabaseClient<_Database = any, _SchemaName = any, _Schema = any> = DbClient;

/** Alias de compatibilité pour `PostgrestError`. */
export type PostgrestError = import("./query-builder").DbError;

/** Alias de compatibilité pour le type `User` de Supabase Auth. */
export type User = import("@/lib/auth/cognito").AuthUser;
