import "server-only";

import { getPool } from "@/lib/db/pool";

/**
 * Désactive les E-MAILS d'alerte de recherche d'un utilisateur (préférence
 * `alerts.email` de `users.notification_prefs`). Le lien de désinscription
 * est limité aux e-mails d'alerte (cahier des charges §6.2) : les autres
 * canaux et préférences ne changent pas. Appelée seulement après vérification
 * du jeton signé.
 */
export async function disableSearchAlerts(userId: string): Promise<boolean> {
  const res = await getPool().query(
    `UPDATE public.users
        SET notification_prefs = jsonb_set(
              jsonb_set(COALESCE(notification_prefs, '{}'::jsonb), '{alerts}',
                        COALESCE(notification_prefs->'alerts', '{"push": true, "sms": false}'::jsonb), true),
              '{alerts,email}', 'false'::jsonb, true)
      WHERE id = $1`,
    [userId],
  );
  return (res.rowCount ?? 0) > 0;
}
