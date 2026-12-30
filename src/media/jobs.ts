import { invalidateAlbum } from "@/gallery/cache";
import { touchAlbum } from "@/gallery/touch";
import { pool } from "@/prisma/pool";
import { db } from "@/prisma/db";

import { generateScaledMedia, type ProducedMedia } from "./pipeline";
import { type MediaBackend, mediaStorage, storageFor } from "./storage";
import { isEnvironmentError, WorkerEnvironmentError } from "./workerHealth";
import { required } from "@/prisma/include";

export interface ClaimedJob {
  id: string;
  photoId: string;
}

const maxAttempts = 3;

/** Takes one pending job, marking it running; concurrent workers never claim the same job. */
export async function claimJob(): Promise<ClaimedJob | null> {
  const { rows } = await pool.query<{ id: string; photo_id: string }>(
    `update v4_media_job
     set status = 'running', started_at = now(), attempts = attempts + 1
     where id = (
       select id from v4_media_job where status = 'pending' order by created_at for update skip locked limit 1
     )
     returning id, photo_id`,
  );
  const row = rows[0];
  return row ? { id: row.id, photoId: row.photo_id } : null;
}

async function readAll(backend: MediaBackend, key: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of await storageFor(backend).getStream(key)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function isLandscape(media: { width: number; height: number } | undefined): boolean {
  return !!media && media.width >= media.height;
}

/**
 * The first landscape photo with a thumbnail, else the first photo with a thumbnail. Used when an
 * album has no thumbnail or lost it.
 */
export async function pickAutoThumbnail(albumId: string): Promise<string | null> {
  const photos = await db.orm.public.Photo.where({ albumId })
    .include("media")
    .orderBy([(p) => p.ordering.asc(), (p) => p.takenAt.asc(), (p) => p.slug.asc()])
    .all();
  const candidates = photos.filter((p) => p.media.some((m) => m.role === "thumbnail"));
  const landscape = candidates.find((p) => isLandscape(p.media.find((m) => m.role === "original")));
  return (landscape ?? candidates[0])?.id ?? null;
}

type ScaledMediaRow = Pick<ProducedMedia, "role" | "format"> & { id: string };

/**
 * Makes the photo's scaled rows match `produced`: an existing role/format row is repointed at the
 * new file, others are created, and rows for variants the pipeline no longer produces are removed.
 * A re-run of a job (a retry, or a photo re-queued after its files went stale) therefore ends up
 * with exactly the current set. Files a replaced row pointed at are left in place: for a photo
 * migrated from the legacy site they are the old previews, which the legacy admin still serves.
 */
async function replaceScaledMedia(
  photoId: string,
  current: readonly ScaledMediaRow[],
  produced: readonly ProducedMedia[],
): Promise<void> {
  const variantKey = (m: { role: string; format: string }) => `${m.role}/${m.format}`;
  const existing = new Map(current.filter((m) => m.role !== "original").map((m) => [variantKey(m), m]));
  for (const m of produced) {
    const row = existing.get(variantKey(m));
    if (row) {
      await db.orm.public.Media.where({ id: row.id }).updateFirst({
        width: m.width,
        height: m.height,
        storageKey: m.storageKey,
        backend: m.backend,
        byteSize: m.byteSize,
      });
    } else {
      await db.orm.public.Media.create({ photoId, ...m });
    }
  }
  const producedKeys = new Set(produced.map(variantKey));
  for (const [key, row] of existing) {
    if (!producedKeys.has(key)) await db.orm.public.Media.where({ id: row.id }).deleteFirst();
  }
}

/**
 * Generates the scaled variants for one photo and maintains the album's automatic thumbnail: the
 * first processed photo becomes the thumbnail, and a later landscape photo replaces an
 * automatically chosen portrait one. A failure is recorded on the job; one caused by the worker's
 * surroundings is also thrown as a `WorkerEnvironmentError`.
 */
export async function processMediaJob(job: ClaimedJob): Promise<void> {
  try {
    const photo = await db.orm.public.Photo.where({ id: job.photoId })
      .include("media")
      .include("album", (a) => a.include("thumbnailPhoto", (t) => t.include("media")))
      .first();
    if (!photo) throw new Error(`photo ${job.photoId} not found`);
    const original = photo.media.find((m) => m.role === "original");
    if (!original) throw new Error(`photo ${job.photoId} has no original`);

    // The same base the original was actually stored under, not `photo.path`: they can differ
    // when upload time found the path-derived key already taken by an orphaned file (left behind
    // by a renamed-away album) and picked a disambiguated base instead. Using `photo.path` here
    // would put this photo's own derivatives at that unrelated file's key.
    const keyBase = photo.mediaKeyBase || photo.path;
    const produced = await generateScaledMedia(keyBase, await readAll(original.backend, original.storageKey));
    await replaceScaledMedia(photo.id, photo.media, produced);

    const album = required(photo.album);
    const currentThumbnailOriginal = album.thumbnailPhoto?.media.find((m) => m.role === "original");
    const shouldTakeOver =
      album.thumbnailPhotoId === null ||
      (album.thumbnailIsAuto && !isLandscape(currentThumbnailOriginal) && isLandscape(original));
    if (shouldTakeOver && album.thumbnailPhotoId !== photo.id) {
      await db.orm.public.Album.where({ id: album.id }).updateFirst({ thumbnailPhotoId: photo.id, thumbnailIsAuto: true });
    }

    await db.orm.public.MediaJob.where({ id: job.id }).updateFirst({
      status: "done",
      finishedAt: new Date().toISOString(),
      error: "",
    });
    await touchAlbum(album.id, shouldTakeOver ? album.parentId : null);
    invalidateAlbum(album.id, album.parentId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const current = await db.orm.public.MediaJob.where({ id: job.id }).first();
    const retry = (current?.attempts ?? maxAttempts) < maxAttempts;
    await db.orm.public.MediaJob.where({ id: job.id }).updateFirst({
      status: retry ? "pending" : "failed",
      finishedAt: retry ? null : new Date().toISOString(),
      error: message,
    });
    console.error(`media job ${job.id} for photo ${job.photoId} failed (${retry ? "will retry" : "giving up"}): ${message}`);
    if (isEnvironmentError(error)) throw new WorkerEnvironmentError(message, { cause: error });
  }
}

/** Counts shown to the uploader while the worker catches up. */
export async function albumJobCounts(albumId: string): Promise<{ processing: number; failed: number }> {
  const { rows } = await pool.query<{ processing: string; failed: string }>(
    `select
       count(*) filter (where j.status in ('pending', 'running')) as processing,
       count(*) filter (where j.status = 'failed') as failed
     from v4_media_job j join v4_photo p on p.id = j.photo_id
     where p.album_id = $1`,
    [albumId],
  );
  return { processing: Number(rows[0]?.processing ?? 0), failed: Number(rows[0]?.failed ?? 0) };
}

/** How long a job may stay `running` before its worker is presumed dead. */
export const strandedAfterMinutes = 15;

/**
 * Returns jobs whose worker died mid-job to the queue. A worker that stops gracefully finishes
 * its jobs first, so only a killed pod or a lost node leaves jobs `running` this long. A job that
 * has already used its attempts is marked failed instead of looping forever.
 */
export async function requeueStrandedJobs(): Promise<{ requeued: number; failed: number }> {
  const { rows } = await pool.query<{ status: "pending" | "failed" }>(
    `update v4_media_job
     set status = case when attempts < $2 then 'pending' else 'failed' end::v4_media_job_status,
         started_at = null,
         finished_at = case when attempts < $2 then null else now() end,
         error = case when attempts < $2 then error else 'worker died while processing' end
     where status = 'running' and started_at < now() - make_interval(mins => $1)
     returning status`,
    [strandedAfterMinutes, maxAttempts],
  );
  return {
    requeued: rows.filter((r) => r.status === "pending").length,
    failed: rows.filter((r) => r.status === "failed").length,
  };
}

/** How long a browser's direct upload may sit under `uploads/` before it counts as abandoned. */
const staleUploadMs = 24 * 60 * 60 * 1000;

/**
 * Deletes direct uploads whose `complete` call never came (a closed tab, a failed request). A
 * completed upload is copied to its canonical key and deleted right away, so anything older than a
 * day under `uploads/` is garbage. Returns the number deleted.
 */
export async function cleanupStaleUploads(olderThan: Date = new Date(Date.now() - staleUploadMs)): Promise<number> {
  let deleted = 0;
  for await (const object of mediaStorage.listPrefix("uploads/")) {
    if (object.lastModified >= olderThan) continue;
    await mediaStorage.delete(object.key);
    deleted++;
  }
  return deleted;
}

/**
 * Removes finished jobs so the table stays small: done jobs after a week, failed ones after a
 * month (their error text is the only record of what went wrong). Returns the number deleted.
 */
export async function cleanupFinishedJobs(): Promise<number> {
  const { rowCount } = await pool.query(
    `delete from v4_media_job
     where (status = 'done' and finished_at < now() - interval '7 days')
        or (status = 'failed' and finished_at < now() - interval '30 days')`,
  );
  return rowCount ?? 0;
}
