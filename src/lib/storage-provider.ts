/**
 * @file src/lib/storage-provider.ts
 * @description Cloudflare R2-only cloud object storage adapter (10 GB Free Tier, $0 unlimited
 * egress, 1-year immutable `Cache-Control` headers for Cloudflare Global Edge CDN caching).
 * All uploads strictly target Cloudflare R2 — nothing is ever written to Supabase Storage.
 * (`purgeMediaObject` retains read/delete-only cleanup for any pre-existing legacy URLs.)
 */

import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  createSupabaseAdminClient,
  getMediaBucketName,
  isSupabaseAdminConfigured,
} from "./supabase/admin";

export type StorageProviderKind = "supabase" | "r2";

export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const R2_FREE_TIER_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB Free Tier
export const SUPABASE_FREE_TIER_QUOTA_BYTES = 1024 * 1024 * 1024; // Legacy constant (unused for writes)
export const R2_MAX_UPLOAD_BYTES = 150 * 1024 * 1024; // 150 MB safety cap on R2
export const SUPABASE_MAX_UPLOAD_BYTES = 48 * 1024 * 1024; // Legacy constant (unused for writes)

let cachedR2Client: S3Client | null = null;
let cachedR2Key = "";

/**
 * Crown Canvas strictly uses Cloudflare R2 for all media, newsletter, promotion, audio,
 * partner logo, showcase product, and Studio uploads. Supabase is used strictly for DB/Auth/Realtime.
 */
export function getActiveStorageProvider(): StorageProviderKind {
  return "r2";
}

export function getR2Endpoint(): string | null {
  const explicit = process.env.S3_API?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  if (!accountId) return null;
  return `https://${accountId}.r2.cloudflarestorage.com`;
}

export function getR2PublicBaseUrl(): string | null {
  const base = process.env.R2_PUBLIC_BASE_URL?.trim();
  if (!base) return null;
  return base.replace(/\/+$/, "");
}

export function isR2Configured(): boolean {
  return Boolean(
    getR2Endpoint() &&
    process.env.R2_ACCESS_KEY_ID?.trim() &&
    process.env.R2_SECRET_ACCESS_KEY?.trim() &&
    process.env.R2_BUCKET_NAME?.trim() &&
    getR2PublicBaseUrl()
  );
}

export function isStorageConfigured(): boolean {
  return isR2Configured();
}

export function getStorageQuotaBytes(
  provider: StorageProviderKind = getActiveStorageProvider()
): number {
  return provider === "r2"
    ? R2_FREE_TIER_QUOTA_BYTES
    : SUPABASE_FREE_TIER_QUOTA_BYTES;
}

export function getMaxUploadBytes(
  provider: StorageProviderKind = getActiveStorageProvider()
): number {
  return provider === "r2" ? R2_MAX_UPLOAD_BYTES : SUPABASE_MAX_UPLOAD_BYTES;
}

export function buildR2PublicUrl(
  objectPath: string,
  baseUrlOverride?: string
): string {
  const base = (baseUrlOverride ?? getR2PublicBaseUrl() ?? "").replace(/\/+$/, "");
  const cleanKey = objectPath.replace(/^\/+/, "");
  return `${base}/${cleanKey}`;
}

export function isSupabaseStorageUrl(url?: string | null): boolean {
  if (!url) return false;
  return /supabase\.(co|in)\/storage\/v1\/object\//i.test(url);
}

export function isR2StorageUrl(url?: string | null): boolean {
  if (!url) return false;
  const r2Base = getR2PublicBaseUrl();
  if (r2Base && url.startsWith(r2Base)) return true;
  return /\.(r2\.dev|r2\.cloudflarestorage\.com)(\/|$)/i.test(url);
}

export function resolvePurgeProvider(
  publicUrl?: string | null,
  activeProvider: StorageProviderKind = getActiveStorageProvider()
): StorageProviderKind {
  if (isSupabaseStorageUrl(publicUrl)) return "supabase";
  if (isR2StorageUrl(publicUrl)) return "r2";
  return activeProvider;
}

export function createR2Client(): S3Client {
  const endpoint = getR2Endpoint();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Cloudflare R2 credentials missing. Set R2_ACCOUNT_ID (or S3_API), R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY."
    );
  }

  const cacheKey = `${endpoint}|${accessKeyId}`;
  if (cachedR2Client && cachedR2Key === cacheKey) {
    return cachedR2Client;
  }

  cachedR2Client = new S3Client({
    region: "auto",
    endpoint,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });
  cachedR2Key = cacheKey;
  return cachedR2Client;
}

export async function createSignedMediaUpload(
  objectPath: string,
  contentType = "application/octet-stream"
): Promise<{
  signedUrl: string;
  token?: string;
  uploadHeaders: Record<string, string>;
  storagePath: string;
  publicUrl: string;
  bucket: string;
  provider: StorageProviderKind;
}> {
  const cleanKey = objectPath.replace(/^\/+/, "");
  const bucket = process.env.R2_BUCKET_NAME?.trim();
  if (!bucket || !getR2PublicBaseUrl()) {
    throw new Error(
      "Cloudflare R2 is not configured. Set R2_ACCOUNT_ID (or S3_API), R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, and R2_PUBLIC_BASE_URL."
    );
  }

  const client = createR2Client();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: cleanKey,
    ContentType: contentType,
    CacheControl: IMMUTABLE_CACHE_CONTROL,
  });

  const signedUrl = await getSignedUrl(client, command, { expiresIn: 900 });
  return {
    signedUrl,
    uploadHeaders: {
      "Content-Type": contentType,
      "Cache-Control": IMMUTABLE_CACHE_CONTROL,
    },
    storagePath: cleanKey,
    publicUrl: buildR2PublicUrl(cleanKey),
    bucket,
    provider: "r2",
  };
}

/**
 * Server-side direct binary upload to Cloudflare R2 (used for overwritten live TV
 * proof-of-playback snapshots so Postgres stays lean instead of storing base64 blobs).
 */
export async function uploadBufferToR2(params: {
  objectPath: string;
  body: Buffer | Uint8Array;
  contentType: string;
  cacheControl?: string;
}): Promise<{ storagePath: string; publicUrl: string }> {
  const cleanKey = params.objectPath.replace(/^\/+/, "");
  const bucket = process.env.R2_BUCKET_NAME?.trim();
  if (!bucket || !getR2PublicBaseUrl()) {
    throw new Error("Cloudflare R2 is not configured.");
  }

  const client = createR2Client();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: cleanKey,
      Body: params.body,
      ContentType: params.contentType,
      CacheControl:
        params.cacheControl ?? "public, max-age=30, must-revalidate",
    })
  );

  return {
    storagePath: cleanKey,
    publicUrl: buildR2PublicUrl(cleanKey),
  };
}

/**
 * Permanently deletes an object from the exact cloud storage provider where it lives
 * (Cloudflare R2 or legacy Supabase Storage) to immediately reclaim bucket quota.
 */
export async function purgeMediaObject(
  storagePath: string,
  publicUrl?: string | null
): Promise<{
  purged: boolean;
  provider?: StorageProviderKind;
  reason?: string;
}> {
  if (
    !storagePath ||
    storagePath.startsWith("external:") ||
    storagePath.startsWith("/")
  ) {
    return { purged: false, reason: "External or bundled path" };
  }

  const targetProvider = resolvePurgeProvider(publicUrl);
  const cleanKey = storagePath.replace(/^\/+/, "");

  if (targetProvider === "r2") {
    if (!isR2Configured()) {
      return { purged: false, provider: "r2", reason: "R2 not configured" };
    }
    try {
      const client = createR2Client();
      const bucket = process.env.R2_BUCKET_NAME!.trim();
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: cleanKey,
        })
      );
      return { purged: true, provider: "r2" };
    } catch (err) {
      return {
        purged: false,
        provider: "r2",
        reason: err instanceof Error ? err.message : "R2 delete error",
      };
    }
  }

  if (!isSupabaseAdminConfigured()) {
    return {
      purged: false,
      provider: "supabase",
      reason: "Supabase Storage not configured",
    };
  }

  try {
    const supabase = createSupabaseAdminClient();
    const bucket = getMediaBucketName();
    const { error } = await supabase.storage.from(bucket).remove([cleanKey]);
    if (error) {
      return { purged: false, provider: "supabase", reason: error.message };
    }
    return { purged: true, provider: "supabase" };
  } catch (err) {
    return {
      purged: false,
      provider: "supabase",
      reason: err instanceof Error ? err.message : "Unknown storage error",
    };
  }
}
