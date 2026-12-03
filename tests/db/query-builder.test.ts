/**
 * Tests d'intégration du query builder compatible supabase-js.
 *
 * Prérequis : Postgres local migré + seed (voir infra/aws/migrate.sh).
 *   TEST_DATABASE_URL=postgres://postgres:kazalocal@localhost:54329/kaza \
 *     npx tsx --test tests/db/query-builder.test.ts
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Pool } from "pg";

import { containsPattern } from "../../src/lib/db/filter-value";
import { QueryBuilder, RpcBuilder, type Runner } from "../../src/lib/db/query-builder";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:kazalocal@localhost:54329/kaza";
const pool = new Pool({ connectionString: url, options: "-c TimeZone=UTC" });

const UUID_RE = /^[0-9a-f-]{36}$/i;

function runner(mode: "admin" | "user", userId: string | null = null): Runner {
  return async (fn) => {
    const c = await pool.connect();
    try {
      if (mode === "user") {
        const sub = userId && UUID_RE.test(userId) ? userId : "";
        await c.query(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${sub}', true);`);
      } else {
        await c.query("BEGIN");
      }
      const r = await fn(c);
      await c.query("COMMIT");
      return r;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  };
}

const admin = runner("admin");
const from = (table: string, r: Runner = admin) => new QueryBuilder(r, table);

const OWNER = "b2c3d4e5-f6a7-8901-bcde-f12345678901"; // Jean (OWNER)
const OWNER2 = "c3d4e5f6-a7b8-9012-cdef-123456789012"; // Amina (OWNER)
const TENANT = "d4e5f6a7-b8c9-0123-defa-234567890123"; // Thomas (TENANT)
const STUDENT = "e5f6a7b8-c9d0-1234-efab-345678901234";
const VILLA = "f1a2b3c4-d5e6-7890-abcd-ef1234567890"; // propriété de Jean
const CALAVI = "f4d5e6f7-a8b9-0123-defa-234567890124"; // propriété d'Amina

let rentalId = "";
let rental2Id = "";

before(async () => {
  // Fixtures : une location chez Jean (Thomas) et une chez Amina (Fatou) + paiements.
  const r1 = await from("rentals")
    .insert({ property_id: VILLA, tenant_id: TENANT, start_date: "2026-01-01", monthly_rent: 350000, status: "ACTIVE" })
    .select("id")
    .single();
  assert.equal(r1.error, null, r1.error?.message);
  rentalId = r1.data.id;
  const r2 = await from("rentals")
    .insert({ property_id: CALAVI, tenant_id: STUDENT, start_date: "2026-02-01", monthly_rent: 150000, status: "ACTIVE" })
    .select("id")
    .single();
  assert.equal(r2.error, null, r2.error?.message);
  rental2Id = r2.data.id;
  const p = await from("payments").insert([
    { rental_id: rentalId, user_id: TENANT, amount: 350000, status: "COMPLETED", payment_method: "MOBILE_MONEY" },
    { rental_id: rental2Id, user_id: STUDENT, amount: 150000, status: "COMPLETED", payment_method: "MOBILE_MONEY" },
  ]);
  assert.equal(p.error, null, p.error?.message);
});

after(async () => {
  await from("payments").delete().in("rental_id", [rentalId, rental2Id]);
  await from("rentals").delete().in("id", [rentalId, rental2Id]);
  await pool.end();
});

describe("select", () => {
  it("colonnes simples, eq, order, types JSON", async () => {
    const { data, error } = await from("properties")
      .select("id, title, price, created_at")
      .eq("owner_id", OWNER)
      .order("price", { ascending: false });
    assert.equal(error, null);
    assert.equal(data.length, 5);
    assert.equal(typeof data[0].price, "number", "numeric → nombre JSON");
    assert.equal(data[0].price, 500000);
    assert.match(data[0].created_at, /^\d{4}-\d{2}-\d{2}T/, "date ISO comme PostgREST");
  });

  it("embed un-à-plusieurs + count exact + range (recherche)", async () => {
    const { data, count, error } = await from("properties")
      .select(`*, photos:property_photos (*)`, { count: "exact" })
      .eq("status", "AVAILABLE")
      .order("created_at", { ascending: false })
      .range(0, 2);
    assert.equal(error, null, error?.message);
    assert.equal(count, 7);
    assert.equal(data.length, 3);
    assert.ok(Array.isArray(data[0].photos));
  });

  it("or() avec ilike et and() imbriqué", async () => {
    const { data, error } = await from("properties")
      .select("id, title")
      .or("title.ilike.%villa%,and(price.gte.400000,status.eq.AVAILABLE)");
    assert.equal(error, null, error?.message);
    const titles = data.map((d: { title: string }) => d.title).sort();
    assert.deepEqual(titles, ["Penthouse Ganhi", "Villa Godomey", "Villa Moderne Fidjrossè"]);
  });

  it("or() + containsPattern : saisie neutralisée (pas de clause injectée)", async () => {
    const evil = `zzz,status.neq.ZZZ,and(price.gte.0)`;
    const v = containsPattern(evil);
    const { data, error } = await from("properties").select("id").or(`title.ilike.${v},address.ilike.${v}`);
    assert.equal(error, null, error?.message);
    assert.equal(data?.length, 0, "la saisie est traitée comme du texte");
    const ok = await from("properties").select("id").or(`title.ilike.${containsPattern("villa")}`);
    assert.equal(ok.data?.length, 2);
  });

  it("count + head sans données", async () => {
    const r = await from("saved_properties").select("id", { count: "exact", head: true }).eq("user_id", TENANT);
    assert.equal(r.error, null);
    assert.equal(r.count, 3);
    assert.equal(r.data, null);
  });

  it("embed plusieurs-à-un avec indice par colonne (property:properties!property_id)", async () => {
    const { data, error } = await from("rentals")
      .select("id, tenant_id, property:properties!property_id(owner_id, title)")
      .eq("id", rentalId)
      .single();
    assert.equal(error, null, error?.message);
    assert.equal(data.property.owner_id, OWNER);
    assert.equal(data.property.title, "Villa Moderne Fidjrossè");
  });

  it("indice par nom de contrainte (rentals_property_id_fkey)", async () => {
    const { data, error } = await from("rentals")
      .select("id, property:properties!rentals_property_id_fkey(owner_id)")
      .eq("id", rentalId)
      .maybeSingle();
    assert.equal(error, null, error?.message);
    assert.equal(data.property.owner_id, OWNER);
  });

  it("!inner imbriqué + filtre sur colonne embarquée (owner-activity.ts)", async () => {
    const { data, error } = await from("payments")
      .select(`
        id, amount, status, payment_method, created_at, rental_id,
        rental:rentals!inner(
          id,
          property:properties!inner(id, title, owner_id)
        ),
        tenant:users!payments_user_id_fkey(first_name, last_name)
      `)
      .eq("rental.property.owner_id", OWNER)
      .order("created_at", { ascending: false });
    assert.equal(error, null, error?.message);
    assert.equal(data.length, 1, "seul le paiement du bien de Jean");
    assert.equal(data[0].rental.property.owner_id, OWNER);
    assert.equal(data[0].tenant.first_name, "Thomas");
  });

  it("filtre embarqué sans !inner : filtre la relation, pas le parent", async () => {
    const { data, error } = await from("payments")
      .select("id, rental:rentals(id, tenant_id)")
      .eq("rental.tenant_id", TENANT)
      .in("rental_id", [rentalId, rental2Id]);
    assert.equal(error, null, error?.message);
    assert.equal(data.length, 2);
    const nulls = data.filter((d: { rental: unknown }) => d.rental === null);
    assert.equal(nulls.length, 1);
  });

  it("properties!inner sans indice (relation unique)", async () => {
    const { data, error } = await from("rentals")
      .select("id, tenant_id, property_id, properties!inner(owner_id, title)")
      .eq("properties.owner_id", OWNER2);
    assert.equal(error, null, error?.message);
    assert.equal(data.length, 1);
    assert.equal(data[0].properties.owner_id, OWNER2);
  });

  it("single() sans ligne → PGRST116, maybeSingle() → null", async () => {
    const a = await from("users").select("id").eq("email", "nobody@example.invalid").single();
    assert.equal(a.error?.code, "PGRST116");
    assert.equal(a.data, null);
    const b = await from("users").select("id").eq("email", "nobody@example.invalid").maybeSingle();
    assert.equal(b.error, null);
    assert.equal(b.data, null);
  });

  it("not(is null), is(null), in vide, neq", async () => {
    const a = await from("properties").select("id").not("location", "is", null);
    assert.equal(a.error, null);
    assert.equal(a.data.length, 8);
    const b = await from("properties").select("id").in("id", []);
    assert.equal(b.data?.length, 0);
    const c = await from("properties").select("id").neq("status", "AVAILABLE");
    assert.equal(c.data?.length, 1);
  });

  it("filtre sur chemin JSON (metadata->>clé, a->b->>c)", async () => {
    const key = `json_${Date.now()}`;
    await from("platform_settings").insert({ key, value: { public: { slug: "agence-test" }, offer_id: "abc" } });
    const a = await from("platform_settings").select("key").eq("value->>offer_id", "abc").eq("key", key);
    assert.equal(a.error, null, a.error?.message);
    assert.equal(a.data?.length, 1);
    const b = await from("platform_settings").select("key").eq("value->public->>slug", "agence-test").eq("key", key);
    assert.equal(b.error, null, b.error?.message);
    assert.equal(b.data?.length, 1);
    await from("platform_settings").delete().eq("key", key);
  });

  it("erreur Postgres remontée (colonne inconnue)", async () => {
    const r = await from("properties").select("nope");
    assert.equal(r.error?.code, "42703");
    assert.equal(r.data, null);
  });
});

describe("écritures", () => {
  it("insert + select, update + select, upsert onConflict, delete", async () => {
    const ins = await from("saved_properties").insert({ user_id: STUDENT, property_id: VILLA }).select("id, user_id").single();
    assert.equal(ins.error, null, ins.error?.message);
    assert.equal(ins.status, 201);

    const dup = await from("saved_properties").insert({ user_id: STUDENT, property_id: VILLA });
    assert.equal(dup.error?.code, "23505", "violation d'unicité remontée telle quelle");

    const up = await from("properties").update({ views_count: 999 }).eq("id", VILLA).select("views_count").single();
    assert.equal(up.error, null, up.error?.message);
    assert.equal(up.data.views_count, 999);

    const del = await from("saved_properties").delete().eq("id", ins.data.id);
    assert.equal(del.error, null);
    assert.equal(del.data, null);
  });

  it("annonce : point PostGIS (EWKT), text[] et scènes 360° jsonb", async () => {
    const ins = await from("properties")
      .insert({
        owner_id: OWNER,
        title: "Test PostGIS",
        description: "Annonce de test",
        price: 100000,
        bedrooms: 1,
        bathrooms: 1,
        amenities: ["WiFi", "Parking"],
        location: "SRID=4326;POINT(2.4 6.36)",
        panorama_scenes: [{ url: "https://example.com/p.jpg", title: "Salon" }],
        panorama_url: "https://example.com/p.jpg",
        property_type: "APARTMENT",
        status: "PENDING_REVIEW",
      })
      .select("id, amenities, panorama_scenes, location")
      .single();
    assert.equal(ins.error, null, ins.error?.message);
    assert.deepEqual(ins.data.amenities, ["WiFi", "Parking"]);
    assert.equal(ins.data.panorama_scenes[0].title, "Salon");
    assert.ok(ins.data.location, "géographie renvoyée");
    await from("properties").delete().eq("id", ins.data.id);
  });

  it("jsonb sérialisé à l'insertion (objet) et à la lecture", async () => {
    const key = `test_${Date.now()}`;
    const ins = await from("platform_settings").upsert({ key, value: { maintenanceMode: true, list: [1, 2] } }, { onConflict: "key" });
    assert.equal(ins.error, null, ins.error?.message);
    const again = await from("platform_settings").upsert({ key, value: { maintenanceMode: false } }, { onConflict: "key" });
    assert.equal(again.error, null, again.error?.message);
    const r = await from("platform_settings").select("value").eq("key", key).single();
    assert.deepEqual(r.data.value, { maintenanceMode: false });
    await from("platform_settings").delete().eq("key", key);
  });
});

describe("RLS (client utilisateur)", () => {
  it("chaque utilisateur ne voit que ses favoris", async () => {
    const t = await from("saved_properties", runner("user", TENANT)).select("id");
    const s = await from("saved_properties", runner("user", STUDENT)).select("id");
    const anon = await from("saved_properties", runner("user", null)).select("id");
    assert.equal(t.data?.length, 3);
    assert.equal(s.data?.length, 1);
    assert.equal(anon.data?.length, 0);
  });

  it("insertion refusée si on usurpe un autre user_id", async () => {
    const r = await from("saved_properties", runner("user", STUDENT)).insert({ user_id: TENANT, property_id: CALAVI });
    assert.equal(r.error?.code, "42501");
  });
});

describe("rpc", () => {
  it("fonction void et fonction inconnue", async () => {
    const ok = await new RpcBuilder(admin, "bump_webhook_failure", { p_id: "00000000-0000-0000-0000-000000000000" });
    assert.equal(ok.error, null, ok.error?.message);
    const ko = await new RpcBuilder(admin, "does_not_exist", {});
    assert.equal(ko.error?.code, "PGRST202");
  });
});
