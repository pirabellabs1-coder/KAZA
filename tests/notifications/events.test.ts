/**
 * Tests d'intégration des notifications d'événements (notifyUser).
 *
 * Prérequis : Postgres local migré (voir infra/aws/migrate.sh).
 *   DATABASE_URL=postgres://postgres:<mdp>@localhost:54329/kaza \
 *     npx tsx --conditions=react-server --test tests/notifications/events.test.ts
 *
 * Sans RESEND_API_KEY, l'e-mail est seulement journalisé (« logged »).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { getPool } from "../../src/lib/db/pool";
import { notifyUser } from "../../src/lib/notifications/events";

const REF = `test-${Date.now()}`;
let recipient = "";
let actor = "";

async function rowsFor(ref: string): Promise<{ user_id: string; type: string; link: string }[]> {
  const r = await getPool().query(
    `SELECT user_id, type::text AS type, link FROM public.notifications WHERE metadata->>'event' = $1`,
    [ref],
  );
  return r.rows;
}

describe("notifyUser", () => {
  before(async () => {
    delete process.env.RESEND_API_KEY;
    const r = await getPool().query<{ id: string }>(`SELECT id FROM public.users ORDER BY created_at LIMIT 2`);
    assert.ok(r.rows.length >= 2, "il faut au moins deux utilisateurs dans la base de test");
    [recipient, actor] = [r.rows[0].id, r.rows[1].id];
  });

  after(async () => {
    await getPool().query(`DELETE FROM public.notifications WHERE metadata->>'event' LIKE $1`, [`${REF}%`]);
    await getPool().end();
  });

  it("écrit une seule notification interne pour le destinataire", async () => {
    const out = await notifyUser({
      userId: recipient,
      actorId: actor,
      type: "message_received",
      title: "Nouveau message",
      body: "Bonjour",
      link: `/messages/${actor}`,
      eventRef: `${REF}:a`,
      email: { subject: "Nouveau message", paragraphs: ["Bonjour"], buttonLabel: "Lire" },
    });
    assert.equal(out.inApp, "sent");
    assert.equal(out.email, "logged");
    const rows = await rowsFor(`${REF}:a`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, recipient);
    assert.equal(rows[0].type, "message_received");
  });

  it("ne notifie jamais l'auteur de sa propre action", async () => {
    const out = await notifyUser({
      userId: actor,
      actorId: actor,
      type: "message_received",
      title: "x",
      body: "x",
      link: "/messages",
      eventRef: `${REF}:b`,
      email: false,
    });
    assert.deepEqual(out, { inApp: "skipped", email: "skipped", push: "skipped" });
    assert.equal((await rowsFor(`${REF}:b`)).length, 0);
  });

  it("limite l'e-mail à un par conversation dans la fenêtre, pas la notification interne", async () => {
    const base = {
      userId: recipient,
      actorId: actor,
      type: "message_received" as const,
      title: "Nouveau message",
      body: "1",
      link: `/messages/${actor}`,
      email: { subject: "s", paragraphs: ["p"], buttonLabel: "Lire" },
      emailThrottleSeconds: 900,
      emailThrottleKey: `${REF}:conversation`,
    };
    const first = await notifyUser({ ...base, eventRef: `${REF}:c1` });
    const second = await notifyUser({ ...base, eventRef: `${REF}:c2` });
    assert.equal(first.email, "logged");
    assert.equal(second.email, "throttled");
    assert.equal(second.inApp, "sent");
    assert.equal((await rowsFor(`${REF}:c2`)).length, 1);
  });

  it("refuse un lien externe et ne lève jamais d'exception", async () => {
    const out = await notifyUser({
      userId: recipient,
      type: "system",
      title: "t",
      body: "b",
      link: "https://exemple.invalide/hameconnage",
      eventRef: `${REF}:d`,
      email: false,
    });
    assert.equal(out.inApp, "sent");
    assert.equal((await rowsFor(`${REF}:d`))[0].link, "/notifications");

    const ghost = await notifyUser({
      userId: "00000000-0000-0000-0000-000000000000",
      type: "system",
      title: "t",
      body: "b",
      link: "/",
      eventRef: `${REF}:e`,
      email: false,
    });
    assert.equal(ghost.inApp, "failed");
  });
});
