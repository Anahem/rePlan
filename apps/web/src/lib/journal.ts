import {
  TZ_HEADER,
  newId,
  timelineResponseSchema,
  type BlockKind,
  type PhotoMetaInput,
  type Post,
  type PostCreateBody,
  type TimelineResponse,
} from '@replan/shared';
import { useSyncExternalStore } from 'react';
import { api, deviceTimeZone } from './api';
import { enqueue, localDb, onSynced, type UploadEntry } from './offline';
import { photoMaxEdge } from './settings';

export const TIMELINE_KEY = ['timeline'] as const;

export interface TimelineFilters {
  kind?: BlockKind;
  blockId?: string;
  only?: 'posts' | 'photos';
}

export async function fetchTimeline(
  filters: TimelineFilters,
  before?: string,
): Promise<TimelineResponse> {
  const params = new URLSearchParams();
  if (before) params.set('before', before);
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.blockId) params.set('block_id', filters.blockId);
  if (filters.only) params.set('only', filters.only);
  const qs = params.toString();
  return timelineResponseSchema.parse(await api(`/api/timeline${qs ? `?${qs}` : ''}`));
}

// ---- photo preparation (SPEC §8 steps 1–2) ---------------------------------

export interface PreparedPhoto {
  meta: PhotoMetaInput & { id: string };
  blob: Blob;
}

interface ExifData {
  latitude?: number;
  longitude?: number;
  DateTimeOriginal?: Date;
  CreateDate?: Date;
  Make?: string;
  Model?: string;
  LensModel?: string;
  ExifImageWidth?: number;
  ExifImageHeight?: number;
}

/**
 * Reads the metadata of the original file first, then converts it to a JPEG of at
 * most the Settings photo size (default 2560 px) on the long edge. Only rounded coordinates ever reach the server.
 */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  let exif: ExifData | null = null;
  try {
    const exifr = (await import('exifr')).default;
    exif = ((await exifr.parse(file, { tiff: true, exif: true, gps: true })) ??
      null) as ExifData | null;
  } catch {
    // No readable metadata: the photo still goes up, without it.
  }
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, photoMaxEdge() / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', 0.88),
  );
  const taken = exif?.DateTimeOriginal ?? exif?.CreateDate;
  const round = (x: number | undefined) =>
    typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 100) / 100 : null;
  const camera = [exif?.Make, exif?.Model].filter(Boolean).join(' ').trim();
  return {
    blob,
    meta: {
      id: newId(),
      taken_at:
        taken instanceof Date && !Number.isNaN(taken.getTime()) ? taken.toISOString() : null,
      // Rounded on the phone too, so exact coordinates never leave it.
      lat: round(exif?.latitude),
      lng: round(exif?.longitude),
      camera: camera ? camera.slice(0, 120) : null,
      lens: exif?.LensModel?.slice(0, 120) ?? null,
      original_width: exif?.ExifImageWidth ?? (scale < 1 ? Math.round(w / scale) : w),
      original_height: exif?.ExifImageHeight ?? (scale < 1 ? Math.round(h / scale) : h),
    },
  };
}

// ---- posts -----------------------------------------------------------------

/**
 * Queues a post in the outbox and its photos in the upload queue. Logging never
 * waits for uploads (SPEC §8 step 3).
 */
export async function savePost(input: {
  blockId: string;
  blockName: string;
  kind: BlockKind;
  date: string;
  text: string | null;
  photos: PreparedPhoto[];
}): Promise<Post> {
  const id = newId();
  const now = new Date().toISOString();
  const body: PostCreateBody = {
    id,
    block_id: input.blockId,
    date: input.date,
    text: input.text?.trim() || null,
    photos: input.photos.map((p) => p.meta),
  };
  const preview: Post = {
    id,
    blockId: input.blockId,
    blockName: input.blockName,
    kind: input.kind,
    date: input.date,
    text: body.text ?? null,
    createdAt: now,
    tz: deviceTimeZone(),
    photos: input.photos.map((p) => ({
      id: p.meta.id,
      postId: id,
      width: null,
      height: null,
      takenAt: p.meta.taken_at ?? null,
      latRounded: p.meta.lat ?? null,
      lngRounded: p.meta.lng ?? null,
      uploadStatus: 'pending',
      archived: false,
      createdAt: now,
    })),
  };
  await localDb.uploads.bulkPut(
    input.photos.map((p) => ({
      id: p.meta.id,
      postId: id,
      blob: p.blob,
      createdAt: now,
      attempts: 0,
      nextAt: 0,
      error: null,
    })),
  );
  await refreshUploads();
  await enqueue('/api/posts', body, preview, 'post');
  return preview;
}

export const editPostText = (id: string, text: string | null): Promise<Post> =>
  api(`/api/posts/${id}`, { method: 'PATCH', body: { text } });

export const archivePhoto = (id: string): Promise<unknown> =>
  api(`/api/photos/${id}/archive`, { method: 'POST' });

// ---- upload queue ----------------------------------------------------------

let uploads: UploadEntry[] = [];
const listeners = new Set<() => void>();

async function refreshUploads() {
  try {
    uploads = await localDb.uploads.orderBy('createdAt').toArray();
  } catch {
    uploads = [];
  }
  listeners.forEach((l) => l());
}

/** Photos still waiting to upload. */
export function useUploads(): UploadEntry[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => uploads,
    () => uploads,
  );
}

/** 5 s, 10 s, 20 s … up to 30 minutes. */
export const backoffMs = (attempts: number) => Math.min(30 * 60_000, 5_000 * 2 ** attempts);

let running: Promise<void> | null = null;
const uploadedListeners = new Set<() => void>();

/** Called after a photo finishes uploading, e.g. to refetch the timeline. */
export function onUploaded(fn: () => void): () => void {
  uploadedListeners.add(fn);
  return () => uploadedListeners.delete(fn);
}

/** Sends due photos, one at a time. A failure waits longer each time. */
export function processUploads(now = Date.now()): Promise<void> {
  if (running) return running;
  running = (async () => {
    let done = 0;
    try {
      const due = (await localDb.uploads.orderBy('createdAt').toArray()).filter(
        (u) => !u.error && u.nextAt <= now,
      );
      for (const u of due) {
        // The post goes first, through the outbox.
        if (await localDb.outbox.get(u.postId)) continue;
        let res: Response;
        try {
          res = await fetch(`/api/photos/${u.id}`, {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'content-type': 'image/jpeg', [TZ_HEADER]: deviceTimeZone() },
            body: u.blob,
          });
        } catch {
          await localDb.uploads.update(u.id, {
            attempts: u.attempts + 1,
            nextAt: Date.now() + backoffMs(u.attempts),
          });
          break; // offline: try again later
        }
        if (res.ok) {
          await localDb.uploads.delete(u.id);
          done++;
        } else if (res.status === 400 || res.status === 413 || res.status === 415) {
          await localDb.uploads.update(u.id, { error: `Refused (${res.status})` });
        } else {
          await localDb.uploads.update(u.id, {
            attempts: u.attempts + 1,
            nextAt: Date.now() + backoffMs(u.attempts),
          });
        }
      }
    } finally {
      running = null;
      await refreshUploads();
      if (done) uploadedListeners.forEach((l) => l());
    }
  })();
  return running;
}

export async function discardUpload(id: string) {
  await localDb.uploads.delete(id);
  await refreshUploads();
}

/** Uploads in the background: now, when online, after the outbox syncs, and every 15 s. */
export function startUploads(): () => void {
  void refreshUploads().then(() => processUploads());
  const kick = () => void processUploads();
  window.addEventListener('online', kick);
  const off = onSynced(kick);
  const timer = window.setInterval(() => {
    if (navigator.onLine && uploads.some((u) => !u.error)) kick();
  }, 15_000);
  return () => {
    window.removeEventListener('online', kick);
    off();
    window.clearInterval(timer);
  };
}

/** A blob URL for a photo still on the device, or null. */
export function localPhotoUrl(entry: UploadEntry | undefined): string | null {
  return entry ? URL.createObjectURL(entry.blob) : null;
}
