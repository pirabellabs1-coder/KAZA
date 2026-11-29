-- =============================================================================
-- 00081 — Lecture des mouvements d'argent par l'administration
-- =============================================================================
-- Les pages admin (Transactions, tableau de bord, export finance) lisent avec le
-- client RLS de l'administrateur connecté. Or `payments`, `wallet_transactions`,
-- `user_wallets` et `escrow_payments` n'avaient que des politiques « propriétaire
-- de la ligne » : l'admin ne voyait donc aucun paiement des utilisateurs.
--
-- Ajout de politiques en LECTURE SEULE pour le rôle ADMIN (même forme que
-- 00067 agency_invoices_admin_read). Aucune écriture n'est ouverte.
-- =============================================================================

DROP POLICY IF EXISTS "payments_admin_read" ON public.payments;
CREATE POLICY "payments_admin_read" ON public.payments
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'ADMIN')
  );

DROP POLICY IF EXISTS "wallet_tx_admin_read" ON public.wallet_transactions;
CREATE POLICY "wallet_tx_admin_read" ON public.wallet_transactions
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'ADMIN')
  );

DROP POLICY IF EXISTS "wallets_admin_read" ON public.user_wallets;
CREATE POLICY "wallets_admin_read" ON public.user_wallets
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'ADMIN')
  );

DROP POLICY IF EXISTS "escrow_payments_admin_read" ON public.escrow_payments;
CREATE POLICY "escrow_payments_admin_read" ON public.escrow_payments
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = 'ADMIN')
  );
