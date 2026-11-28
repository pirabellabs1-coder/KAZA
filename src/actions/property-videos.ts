"use server";

// =============================================================================
// Kaabo — Vidéos d'annonce (Server Actions)
//
// Flux :
//   1. createVideoUploadTicket() → POST présigné S3 (type + taille imposés),
//      chemin `property-videos/temp/<userId>/<uuid>.<ext>`.
//   2. Le navigateur envoie la vidéo DIRECTEMENT à S3 (pas de transit serveur).
//   3. saveUploadedVideo(propertyId, path) → vérifie le propriétaire, le
//      préfixe du chemin et l'objet réellement présent dans S3 (HeadObject),
//      puis enregistre la ligne `property_videos`.
// L'analyse anti-fraude (src/lib/verification) lit ensuite la vidéo.
// =============================================================================

import "server-only";

import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/db/server";
import { createPresignedUpload, headObject, publicBaseUrl } from "@/lib/db/storage";

const MAX_VIDEO_BYTES = 200 * 1024 * 1024; // 200 Mo

const VIDEO_TYPES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

type Result<T = undefined> = { success: true; data: T } | { success: false; error: string };

export async function createVideoUploadTicket(input: {
  contentType: string;
  size: number;
}): Promise<Result<{ url: string; fields: Record<string, string>; path: string; publicUrl: string }>> {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { success: false, error: "Vous devez être connecté." };

  const ext = VIDEO_TYPES[input?.contentType];
  if (!ext) {
    return { success: false, error: "Format non supporté (MP4, MOV ou WEBM)." };
  }
  if (!Number.isFinite(input.size) || input.size <= 0 || input.size > MAX_VIDEO_BYTES) {
    return { success: false, error: "Vidéo trop volumineuse (200 Mo maximum)." };
  }

  const path = `temp/${user.id}/${crypto.randomUUID()}.${ext}`;
  try {
    const ticket = await createPresignedUpload({
      bucket: "property-videos",
      path,
      contentType: input.contentType,
      maxBytes: MAX_VIDEO_BYTES,
    });
    return {
      success: true,
      data: {
        url: ticket.url,
        fields: ticket.fields,
        path,
        publicUrl: `${publicBaseUrl()}/${ticket.key}`,
      },
    };
  } catch (err) {
    console.error("[property-videos] ticket:", err);
    return { success: false, error: "Impossible de préparer l'envoi de la vidéo." };
  }
}

export async function saveUploadedVideo(
  propertyId: string,
  path: string,
): Promise<Result<{ id: string }>> {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { success: false, error: "Vous devez être connecté." };

  // Le chemin doit appartenir à l'utilisateur (zone temporaire de son upload).
  const prefix = `temp/${user.id}/`;
  if (typeof path !== "string" || !path.startsWith(prefix) || path.includes("..")) {
    return { success: false, error: "Chemin de vidéo invalide." };
  }
  const ext = path.split(".").pop() ?? "";
  const mime = Object.entries(VIDEO_TYPES).find(([, e]) => e === ext)?.[0];
  if (!mime) return { success: false, error: "Format de vidéo invalide." };

  const { data: prop } = await db
    .from("properties")
    .select("owner_id")
    .eq("id", propertyId)
    .maybeSingle();
  if (!prop || prop.owner_id !== user.id) {
    return { success: false, error: "Bien introuvable ou non autorisé." };
  }

  const head = await headObject("property-videos", path);
  if (!head || head.size <= 0) {
    return { success: false, error: "La vidéo n'a pas été reçue. Réessayez l'envoi." };
  }

  const videoUrl = db.storage.from("property-videos").getPublicUrl(path).data.publicUrl;
  const { data, error } = await db
    .from("property_videos")
    .insert({
      property_id: propertyId,
      video_url: videoUrl,
      storage_path: path,
      mime_type: head.contentType ?? mime,
      size_bytes: head.size,
    })
    .select("id")
    .single();
  if (error || !data) {
    return { success: false, error: error?.message ?? "Enregistrement de la vidéo impossible." };
  }

  revalidatePath(`/properties/${propertyId}`);
  revalidatePath("/owner/properties");
  return { success: true, data: { id: data.id } };
}

export async function deletePropertyVideo(
  propertyId: string,
  videoId: string,
): Promise<Result> {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { success: false, error: "Vous devez être connecté." };

  // RLS : seul le propriétaire du bien peut supprimer.
  const { data: video } = await db
    .from("property_videos")
    .delete()
    .eq("id", videoId)
    .eq("property_id", propertyId)
    .select("storage_path")
    .maybeSingle();
  if (!video) return { success: false, error: "Vidéo introuvable." };

  await db.storage.from("property-videos").remove([video.storage_path]);
  revalidatePath(`/properties/${propertyId}`);
  return { success: true, data: undefined };
}
