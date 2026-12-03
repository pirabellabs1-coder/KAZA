import "server-only";

import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Stockage de fichiers sur S3, avec la même API que `supabase.storage`
 * (sous-ensemble utilisé : upload, getPublicUrl, createSignedUrl, remove,
 * download).
 *
 * Un seul bucket S3 (S3_BUCKET), un préfixe par « bucket » logique :
 *   avatars/            public  (servi par CloudFront : S3_PUBLIC_BASE_URL)
 *   property-photos/    public
 *   property-videos/    public  (vidéos d'annonce, envoyées en direct par le navigateur)
 *   identity-documents/ privé   (URL signées de courte durée uniquement)
 *   contracts/          privé
 *
 * Autorisation (remplace les policies storage.objects de Supabase) :
 *   - client admin : accès complet ;
 *   - client utilisateur : écriture/suppression limitées aux chemins
 *     commençant par `<userId>/` ou `temp/<userId>/` ; lecture signée des
 *     buckets privés limitée aux mêmes chemins.
 */

const PUBLIC_BUCKETS = new Set(["avatars", "property-photos", "property-videos"]);
const KNOWN_BUCKETS = new Set([
  "avatars",
  "property-photos",
  "property-videos",
  "identity-documents",
  "contracts",
]);

const globalForS3 = globalThis as unknown as { __kazaS3?: S3Client };

function s3(): S3Client {
  return (globalForS3.__kazaS3 ??= new S3Client({
    region: process.env.AWS_REGION ?? "eu-north-1",
  }));
}

function bucketName(): string {
  const b = process.env.S3_BUCKET;
  if (!b) throw new Error("S3_BUCKET manquant");
  return b;
}

export function publicBaseUrl(): string {
  const base = process.env.S3_PUBLIC_BASE_URL;
  if (base) return base.replace(/\/+$/, "");
  return `https://${process.env.S3_BUCKET ?? "bucket"}.s3.${process.env.AWS_REGION ?? "eu-north-1"}.amazonaws.com`;
}

export interface StorageError {
  message: string;
  statusCode: string;
  error: string;
}

function storageError(message: string, statusCode = "400", error = "Bad Request"): StorageError {
  return { message, statusCode, error };
}

function cleanPath(path: string): string {
  const p = path.replace(/^\/+/, "");
  if (p === "" || p.includes("..") || p.includes("\\")) {
    throw Object.assign(new Error(`Chemin de fichier invalide : "${path}"`), { statusCode: "400" });
  }
  return p;
}

type Body = Blob | ArrayBuffer | ArrayBufferView | Buffer | string;

async function toBuffer(body: Body): Promise<Buffer | string> {
  if (typeof body === "string") return body;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  // Blob / File
  return Buffer.from(await (body as Blob).arrayBuffer());
}

export class StorageBucket {
  constructor(
    private readonly bucket: string,
    private readonly resolveUserId: () => Promise<string | null>,
    private readonly admin: boolean,
  ) {}

  private key(path: string): string {
    return `${this.bucket}/${cleanPath(path)}`;
  }

  /** Vérifie qu'un client utilisateur n'agit que sur ses propres fichiers. */
  private async allowed(path: string): Promise<boolean> {
    if (this.admin) return true;
    const userId = await this.resolveUserId();
    if (!userId) return false;
    const p = cleanPath(path);
    return p.startsWith(`${userId}/`) || p.startsWith(`temp/${userId}/`);
  }

  async upload(
    path: string,
    body: Body,
    options?: { contentType?: string; upsert?: boolean; cacheControl?: string },
  ) {
    try {
      if (!(await this.allowed(path))) {
        return { data: null, error: storageError("new row violates row-level security policy", "403", "Unauthorized") };
      }
      const blobType = typeof Blob !== "undefined" && body instanceof Blob ? body.type : undefined;
      await s3().send(
        new PutObjectCommand({
          Bucket: bucketName(),
          Key: this.key(path),
          Body: await toBuffer(body),
          ContentType: options?.contentType ?? blobType ?? "application/octet-stream",
          CacheControl: options?.cacheControl ? `max-age=${options.cacheControl}` : undefined,
          // Sans upsert : refuse d'écraser un fichier existant (comme Supabase).
          IfNoneMatch: options?.upsert ? undefined : "*",
        }),
      );
      const p = cleanPath(path);
      return { data: { path: p, id: p, fullPath: `${this.bucket}/${p}` }, error: null };
    } catch (err) {
      const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
      if (e.$metadata?.httpStatusCode === 412) {
        return { data: null, error: storageError("The resource already exists", "409", "Duplicate") };
      }
      return { data: null, error: storageError(e.message ?? String(err), String(e.$metadata?.httpStatusCode ?? 500)) };
    }
  }

  getPublicUrl(path: string) {
    return { data: { publicUrl: `${publicBaseUrl()}/${this.key(path)}` } };
  }

  async createSignedUrl(path: string, expiresIn: number, _options?: { download?: boolean | string }) {
    try {
      if (!(await this.allowed(path))) {
        return { data: null, error: storageError("Object not found", "404", "not_found") };
      }
      const signedUrl = await getSignedUrl(
        s3(),
        new GetObjectCommand({ Bucket: bucketName(), Key: this.key(path) }),
        { expiresIn: Math.min(Math.max(1, Math.floor(expiresIn)), 7 * 24 * 3600) },
      );
      return { data: { signedUrl, signedURL: signedUrl, path: cleanPath(path) }, error: null };
    } catch (err) {
      return { data: null, error: storageError((err as Error).message ?? String(err), "500") };
    }
  }

  async remove(paths: string[]) {
    try {
      const checks = await Promise.all(paths.map((p) => this.allowed(p)));
      const keys = paths.filter((_, i) => checks[i]).map((p) => this.key(p));
      if (keys.length === 0) return { data: [], error: null };
      await s3().send(
        new DeleteObjectsCommand({
          Bucket: bucketName(),
          Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      return { data: keys.map((k) => ({ name: k.slice(this.bucket.length + 1) })), error: null };
    } catch (err) {
      return { data: null, error: storageError((err as Error).message ?? String(err), "500") };
    }
  }

  async download(path: string) {
    try {
      if (!(await this.allowed(path))) {
        return { data: null, error: storageError("Object not found", "404", "not_found") };
      }
      const res = await s3().send(new GetObjectCommand({ Bucket: bucketName(), Key: this.key(path) }));
      const bytes = await res.Body!.transformToByteArray();
      return { data: new Blob([bytes as unknown as BlobPart], { type: res.ContentType ?? "application/octet-stream" }), error: null };
    } catch (err) {
      return { data: null, error: storageError((err as Error).message ?? String(err), "404", "not_found") };
    }
  }
}

export function createStorage(resolveUserId: () => Promise<string | null>, admin: boolean) {
  return {
    from(bucket: string): StorageBucket {
      if (!KNOWN_BUCKETS.has(bucket)) {
        throw new Error(`Bucket de stockage inconnu : "${bucket}"`);
      }
      return new StorageBucket(bucket, resolveUserId, admin);
    },
  };
}

export type Storage = ReturnType<typeof createStorage>;

export function isPublicBucket(bucket: string): boolean {
  return PUBLIC_BUCKETS.has(bucket);
}

/**
 * Ticket de téléversement DIRECT navigateur → S3 (POST présigné) pour les
 * fichiers trop lourds pour transiter par une server action (vidéos).
 * La politique signée impose le chemin exact, le type MIME et la taille max.
 */
export async function createPresignedUpload(params: {
  bucket: "property-videos";
  path: string;
  contentType: string;
  maxBytes: number;
  expiresInSeconds?: number;
}): Promise<{ url: string; fields: Record<string, string>; key: string }> {
  const { createPresignedPost } = await import("@aws-sdk/s3-presigned-post");
  const key = `${params.bucket}/${cleanPath(params.path)}`;
  const { url, fields } = await createPresignedPost(s3(), {
    Bucket: bucketName(),
    Key: key,
    Conditions: [
      ["content-length-range", 1, params.maxBytes],
      ["eq", "$Content-Type", params.contentType],
    ],
    Fields: { "Content-Type": params.contentType },
    Expires: params.expiresInSeconds ?? 900,
  });
  return { url, fields, key };
}

/** Métadonnées d'un objet (existence, taille, type) — client admin uniquement. */
export async function headObject(
  bucket: string,
  path: string,
): Promise<{ size: number; contentType: string | undefined } | null> {
  const { HeadObjectCommand } = await import("@aws-sdk/client-s3");
  try {
    const res = await s3().send(
      new HeadObjectCommand({ Bucket: bucketName(), Key: `${bucket}/${cleanPath(path)}` }),
    );
    return { size: Number(res.ContentLength ?? 0), contentType: res.ContentType };
  } catch {
    return null;
  }
}
