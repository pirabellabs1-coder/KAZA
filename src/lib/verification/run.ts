import "server-only";

import { createAdminClient } from "@/lib/db/admin";
import { getPool } from "@/lib/db/pool";

import { reviewListingWithAi, type AiOutcome } from "./ai-review";
import {
  analyzeImage,
  distanceKm,
  fetchMedia,
  hammingHex,
  isEditingSoftware,
  toAiJpeg,
  type ImageFacts,
} from "./media-checks";
import { analyzeVideo, type VideoFacts } from "./video-checks";
import { collectListingSignals, RULES_VERSION } from "./signals";

/**
 * Vérification anti-fraude d'une annonce :
 *   1. contrôles automatiques (toujours) : photos réutilisées dans d'autres
 *      annonces, position GPS des photos/de la vidéo vs adresse déclarée,
 *      logiciel de retouche, présence et durée de la vidéo ;
 *   2. analyse IA des médias (si activée) ;
 *   3. score de risque 0-100 + verdict, enregistrés dans listing_verifications.
 * L'IA ne peut pas faire baisser un signal automatique : le score final est
 * au moins égal au score des contrôles automatiques.
 */

export interface Finding {
  code: string;
  level: "info" | "warning" | "danger";
  title: string;
  detail: string;
  source: "auto" | "ia";
}

const WEIGHT = { info: 3, warning: 12, danger: 35 } as const;
const GPS_WARNING_KM = 1.5;
const GPS_DANGER_KM = 5;

function verdictFor(score: number): "OK" | "A_VERIFIER" | "SUSPECT" {
  if (score >= 60) return "SUSPECT";
  if (score >= 25) return "A_VERIFIER";
  return "OK";
}

/** Une vérification est-elle déjà en cours (< 15 min) pour cette annonce ? */
export async function hasRunningVerification(propertyId: string): Promise<boolean> {
  const res = await getPool().query(
    `SELECT 1 FROM public.listing_verifications
      WHERE property_id = $1 AND status IN ('PENDING','RUNNING')
        AND created_at > NOW() - INTERVAL '15 minutes' LIMIT 1`,
    [propertyId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function runListingVerification(propertyId: string, requestedBy: string | null): Promise<string> {
  const pool = getPool();
  const created = await pool.query<{ id: string }>(
    `INSERT INTO public.listing_verifications (property_id, status, requested_by)
     VALUES ($1, 'RUNNING', $2) RETURNING id`,
    [propertyId, requestedBy],
  );
  const verificationId = created.rows[0].id;

  try {
    const admin = createAdminClient();
    const { data: property } = await admin
      .from("properties")
      .select("id, title, description, property_type, bedrooms, bathrooms, square_meters, amenities, address, price")
      .eq("id", propertyId)
      .maybeSingle();
    if (!property) throw new Error("Annonce introuvable");

    const coords = await pool.query<{ lat: number | null; lng: number | null }>(
      `SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng FROM public.properties WHERE id = $1`,
      [propertyId],
    );
    const declared =
      coords.rows[0]?.lat != null && coords.rows[0]?.lng != null
        ? { lat: Number(coords.rows[0].lat), lng: Number(coords.rows[0].lng) }
        : null;

    const { data: photoRows } = await admin
      .from("property_photos")
      .select("photo_url")
      .eq("property_id", propertyId)
      .order("display_order", { ascending: true })
      .limit(30);
    const { data: videoRows } = await admin
      .from("property_videos")
      .select("video_url")
      .eq("property_id", propertyId)
      .order("created_at", { ascending: false })
      .limit(1);

    const findings: Finding[] = [];
    const add = (f: Omit<Finding, "source">) => findings.push({ ...f, source: "auto" });

    // ---- Photos ------------------------------------------------------------
    const photos: { url: string; buf: Buffer; facts: ImageFacts }[] = [];
    for (const row of (photoRows ?? []) as { photo_url: string }[]) {
      const buf = await fetchMedia(row.photo_url);
      if (!buf) continue;
      try {
        photos.push({ url: row.photo_url, buf, facts: await analyzeImage(buf) });
      } catch {
        /* image illisible : ignorée */
      }
    }

    if (photos.length < 3) {
      add({
        code: "few_photos",
        level: "warning",
        title: "Peu de photos exploitables",
        detail: `${photos.length} photo(s) analysable(s) sur ${(photoRows ?? []).length}.`,
      });
    }

    // Photos identiques au sein de l'annonce (même fichier publié plusieurs fois)
    const shaSeen = new Set<string>();
    for (const p of photos) {
      if (shaSeen.has(p.facts.sha256)) {
        add({ code: "dup_internal", level: "info", title: "Photo en double", detail: "La même photo apparaît plusieurs fois dans l'annonce." });
        break;
      }
      shaSeen.add(p.facts.sha256);
    }

    // ---- Vidéo -------------------------------------------------------------
    const videoUrl = ((videoRows ?? []) as { video_url: string }[])[0]?.video_url ?? null;
    let video: VideoFacts | null = null;
    if (!videoUrl) {
      add({ code: "no_video", level: "warning", title: "Pas de vidéo", detail: "Aucune vidéo du logement n'a été fournie." });
    } else {
      video = await analyzeVideo(videoUrl);
      if (!video) {
        add({ code: "video_unreadable", level: "warning", title: "Vidéo illisible", detail: "La vidéo n'a pas pu être analysée." });
      } else {
        if (video.durationS !== null && video.durationS < 10) {
          add({ code: "video_short", level: "warning", title: "Vidéo très courte", detail: `${video.durationS.toFixed(0)} s : trop court pour montrer le logement.` });
        }
        await pool.query(
          `UPDATE public.property_videos SET duration_s = $2, width = $3, height = $4 WHERE video_url = $1`,
          [videoUrl, video.durationS, video.width, video.height],
        );
      }
    }

    // ---- Position GPS (photos et vidéo) vs adresse déclarée ------------------
    const gpsPoints: { label: string; gps: { lat: number; lng: number } }[] = [];
    photos.forEach((p, i) => p.facts.gps && gpsPoints.push({ label: `photo ${i + 1}`, gps: p.facts.gps }));
    if (video?.gps) gpsPoints.push({ label: "vidéo", gps: video.gps });
    if (declared && gpsPoints.length > 0) {
      const far = gpsPoints
        .map((g) => ({ ...g, km: distanceKm(declared, g.gps) }))
        .sort((a, b) => b.km - a.km)[0];
      if (far.km >= GPS_DANGER_KM) {
        add({ code: "gps_far", level: "danger", title: "Médias pris loin de l'adresse", detail: `La ${far.label} a été prise à ${far.km.toFixed(1)} km de la position déclarée de l'annonce.` });
      } else if (far.km >= GPS_WARNING_KM) {
        add({ code: "gps_mismatch", level: "warning", title: "Position des médias à vérifier", detail: `La ${far.label} a été prise à ${far.km.toFixed(1)} km de la position déclarée.` });
      } else {
        add({ code: "gps_ok", level: "info", title: "Position cohérente", detail: `${gpsPoints.length} média(s) géolocalisé(s) à moins de ${GPS_WARNING_KM} km de l'adresse.` });
      }
    }

    // ---- Retouche --------------------------------------------------------------
    const edited = photos.filter((p) => isEditingSoftware(p.facts.software));
    if (edited.length > 0) {
      add({ code: "edited", level: "warning", title: "Photos retouchées", detail: `${edited.length} photo(s) passée(s) par un logiciel de retouche ou de génération (${edited[0].facts.software}).` });
    }

    // ---- Réutilisation dans d'autres annonces -----------------------------------
    const frameFacts: { url: string; facts: ImageFacts }[] = [];
    for (const [i, frame] of (video?.frames ?? []).entries()) {
      try {
        frameFacts.push({ url: `${videoUrl}#frame${i}`, facts: await analyzeImage(frame) });
      } catch {
        /* ignore */
      }
    }
    const mine = [
      ...photos.map((p) => ({ url: p.url, kind: "photo" as const, facts: p.facts })),
      ...frameFacts.map((f) => ({ url: f.url, kind: "video_frame" as const, facts: f.facts })),
    ];
    if (mine.length > 0) {
      const others = await pool.query<{ property_id: string; dhash: string; sha256: string }>(
        `SELECT property_id, dhash, sha256 FROM public.listing_media_hashes
          WHERE property_id <> $1 ORDER BY created_at DESC LIMIT 20000`,
        [propertyId],
      );
      const reused = new Set<string>();
      for (const m of mine) {
        for (const o of others.rows) {
          if (o.sha256 === m.facts.sha256 || hammingHex(o.dhash, m.facts.dhash) <= 4) {
            reused.add(o.property_id);
          }
        }
      }
      if (reused.size > 0) {
        add({
          code: "reused_media",
          level: "danger",
          title: "Médias déjà utilisés dans une autre annonce",
          detail: `Des photos ou images de la vidéo se retrouvent dans ${reused.size} autre(s) annonce(s) : ${[...reused].slice(0, 5).join(", ")}.`,
        });
      }
      // Mémorise les empreintes de cette annonce pour les prochaines comparaisons.
      await pool.query(`DELETE FROM public.listing_media_hashes WHERE property_id = $1`, [propertyId]);
      for (const m of mine) {
        await pool.query(
          `INSERT INTO public.listing_media_hashes (property_id, media_url, media_kind, sha256, dhash)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (property_id, media_url) DO NOTHING`,
          [propertyId, m.url, m.kind, m.facts.sha256, m.facts.dhash],
        );
      }
    }

    // ---- Signaux non visuels (C4) : texte, adresse, téléphone, prix, rythme, compte
    // En cas d'échec, rules_version reste vide : la modération devra confirmer.
    let signalsOk = true;
    try {
      for (const f of await collectListingSignals(pool, propertyId)) add(f);
    } catch (err) {
      signalsOk = false;
      add({
        code: "signals_error",
        level: "warning",
        title: "Contrôles complémentaires indisponibles",
        detail: "Les contrôles de texte, d'adresse et de prix n'ont pas pu être faits : à vérifier manuellement.",
      });
      console.error("[verification] signaux:", (err as Error).message);
    }

    // ---- Analyse IA ------------------------------------------------------------
    const p = property as {
      title: string; description: string; property_type: string; bedrooms: number | null;
      bathrooms: number | null; square_meters: number | null; amenities: string[] | null;
      address: string | null; price: number | null;
    };
    const aiPhotos = await Promise.all(photos.slice(0, 8).map((ph) => toAiJpeg(ph.buf).catch(() => null)));
    const ai: AiOutcome = await reviewListingWithAi(
      {
        title: p.title,
        description: p.description,
        propertyType: p.property_type,
        bedrooms: p.bedrooms,
        bathrooms: p.bathrooms,
        squareMeters: p.square_meters,
        amenities: p.amenities ?? [],
        address: p.address ?? "",
        price: p.price,
      },
      aiPhotos.filter((b): b is Buffer => b !== null),
      video?.frames ?? [],
    );

    if (ai.status === "DONE") {
      for (const f of ai.review.red_flags) {
        findings.push({ code: "ai_flag", level: f.severity, title: f.title, detail: f.detail, source: "ia" });
      }
      if (ai.review.amenities_not_seen.length > 0) {
        findings.push({
          code: "ai_amenities",
          level: "info",
          title: "Équipements non visibles",
          detail: ai.review.amenities_not_seen.join(", "),
          source: "ia",
        });
      }
    }

    // ---- Score -------------------------------------------------------------------
    const autoScore = Math.min(
      100,
      findings.filter((f) => f.source === "auto").reduce((s, f) => s + (f.code === "gps_ok" ? 0 : WEIGHT[f.level]), 0),
    );
    const aiScore = ai.status === "DONE" ? ai.review.risk_score : 0;
    const score = Math.min(100, Math.max(autoScore, aiScore) + (autoScore >= 25 && aiScore >= 25 ? 10 : 0));

    await pool.query(
      `UPDATE public.listing_verifications
          SET status = 'DONE', risk_score = $2, verdict = $3, findings = $4::jsonb,
              ai_summary = $5, ai_model = $6, ai_status = $7, media_counts = $8::jsonb,
              error = $9, completed_at = NOW(), rules_version = $10
        WHERE id = $1`,
      [
        verificationId,
        score,
        verdictFor(score),
        JSON.stringify(findings),
        ai.status === "DONE" ? ai.review.summary : null,
        ai.status === "DISABLED" ? null : ai.model,
        ai.status,
        JSON.stringify({ photos: photos.length, video: videoUrl ? 1 : 0, videoFrames: video?.frames.length ?? 0 }),
        ai.status === "ERROR" ? ai.error : null,
        signalsOk ? RULES_VERSION : null,
      ],
    );
  } catch (err) {
    console.error("[verification] échec:", (err as Error).message);
    await pool.query(
      `UPDATE public.listing_verifications SET status = 'ERROR', error = $2, completed_at = NOW() WHERE id = $1`,
      [verificationId, (err as Error).message.slice(0, 500)],
    );
  }
  return verificationId;
}
