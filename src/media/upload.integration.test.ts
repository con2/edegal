import { readFile } from "node:fs/promises";
import { join } from "node:path";

import sharp, { type Sharp } from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { mediaRoot } from "@/config";
import { moveAlbumPath } from "@/editor/albums";
import { clearRedirect } from "@/gallery/redirects";
import { pool } from "@/prisma/pool";
import { db } from "@/prisma/db";

import { albumJobCounts, claimJob, cleanupFinishedJobs, processMediaJob, requeueStrandedJobs } from "./jobs";
import { mediaStorage } from "./storage";
import { checkMediaWritable, WorkerEnvironmentError } from "./workerHealth";

const { POST: presign } = await import("@/app/api/albums/[albumId]/photos/presign/route");

vi.mock("@/gallery/viewer", () => ({
  getViewer: async () => ({ kind: "user", userId: process.env.TEST_USER_ID, name: "Admin", isPhotographer: true, isAdmin: true }),
}));

const { POST } = await import("@/app/api/albums/[albumId]/photos/route");

async function jpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 100, b: 50 } } })
    .jpeg()
    .toBuffer();
}

function request(albumId: string, name: string, body: Buffer, type = "image/jpeg") {
  return new Request(`http://test/api/albums/${albumId}/photos`, {
    method: "POST",
    headers: { "content-type": type, "x-file-name": encodeURIComponent(name), "content-length": String(body.byteLength) },
    body: new Uint8Array(body),
  });
}

let albumId: string;

beforeAll(async () => {
  await pool.query("truncate v4_redirect, v4_media_job, v4_media, v4_photo, v4_album_credit, v4_album, v4_photographer_link, v4_photographer, v4_terms, v4_user cascade");
  const user = await db.orm.public.User.create({ sub: "test:1", displayName: "Tester" });
  process.env.TEST_USER_ID = user.id;
  const root = await db.orm.public.Album.create({ slug: "", path: "/", title: "Root" });
  const album = await db.orm.public.Album.create({ parentId: root.id, slug: "uploads", path: "/uploads", title: "Uploads", ownerId: user.id });
  albumId = album.id;
});

afterAll(async () => {
  await db.close();
  await pool.end();
});

describe("photo upload and processing", () => {
  it("stores the original, queues a job, and the worker produces variants and the album thumbnail", async () => {
    const portrait = await POST(request(albumId, "IMG_0001.JPG", await jpeg(60, 90)), { params: Promise.resolve({ albumId }) });
    expect(portrait.status).toBe(201);
    const { photoId, path } = (await portrait.json()) as { photoId: string; path: string };
    expect(path).toBe("/uploads/img-0001");

    const photo = await db.orm.public.Photo.where({ id: photoId }).include("media").first();
    expect(photo?.ordering).toBe(0);
    expect(photo?.media.map((m) => m.role)).toEqual(["original"]);
    expect(photo?.media[0].backend).toBe("fs");
    expect(await mediaStorage.stat(photo!.media[0].storageKey)).not.toBeNull();
    expect(await albumJobCounts(albumId)).toEqual({ processing: 1, failed: 0 });

    const job = await claimJob();
    expect(job?.photoId).toBe(photoId);
    await processMediaJob(job!);

    const processed = await db.orm.public.Photo.where({ id: photoId }).include("media").first();
    expect(processed?.media.map((m) => `${m.role}/${m.format}`).sort()).toEqual(
      ["original/jpeg", "preview/avif", "preview/jpeg", "thumbnail/avif", "thumbnail/jpeg"].sort(),
    );
    const album = await db.orm.public.Album.where({ id: albumId }).first();
    expect(album?.thumbnailPhotoId).toBe(photoId);
    expect(album?.thumbnailIsAuto).toBe(true);
    expect(await albumJobCounts(albumId)).toEqual({ processing: 0, failed: 0 });
  });

  it("replaces an automatic portrait thumbnail with the first landscape photo", async () => {
    const landscape = await POST(request(albumId, "IMG_0002.JPG", await jpeg(90, 60)), { params: Promise.resolve({ albumId }) });
    expect(landscape.status).toBe(201);
    const { photoId } = (await landscape.json()) as { photoId: string };
    await processMediaJob((await claimJob())!);
    const album = await db.orm.public.Album.where({ id: albumId }).first();
    expect(album?.thumbnailPhotoId).toBe(photoId);
    expect(await claimJob()).toBeNull();
  });

  // In-camera JPEGs store the sensor's landscape pixels plus an EXIF orientation tag. The file
  // itself is kept as uploaded; dimensions and scaled variants follow the tag.
  it("keeps a tagged original untouched and records its displayed dimensions; variants come out upright", async () => {
    const tagged = await sharp({ create: { width: 90, height: 60, channels: 3, background: "#888" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const response = await POST(request(albumId, "IMG_0003.JPG", tagged), { params: Promise.resolve({ albumId }) });
    expect(response.status).toBe(201);
    const { photoId } = (await response.json()) as { photoId: string };
    await processMediaJob((await claimJob())!);

    const photo = await db.orm.public.Photo.where({ id: photoId }).include("media").first();
    const original = photo!.media.find((m) => m.role === "original")!;
    expect([original.width, original.height]).toEqual([60, 90]);
    expect(await readFile(join(mediaRoot, original.storageKey))).toEqual(tagged);
    for (const variant of photo!.media.filter((m) => m.role !== "original")) {
      expect(variant.height).toBeGreaterThan(variant.width);
    }
  });

  // A retried job, or a photo queued again because its files went stale, must not leave the
  // earlier rows behind or duplicate them.
  it("re-running a job refreshes the existing variant rows instead of adding to them", async () => {
    const photo = await db.orm.public.Photo.where({ path: "/uploads/img-0003" }).include("media").first();
    const before = photo!.media.filter((m) => m.role !== "original");
    const job = await db.orm.public.MediaJob.create({ photoId: photo!.id });
    await processMediaJob(job);
    const after = await db.orm.public.Photo.where({ id: photo!.id }).include("media").first();
    expect(after!.media.filter((m) => m.role !== "original").map((m) => m.id).sort()).toEqual(before.map((m) => m.id).sort());
    expect(after!.media.every((m) => m.byteSize !== null)).toBe(true);
    expect((await db.orm.public.MediaJob.where({ id: job.id }).first())?.status).toBe("done");
  });

  it("stores PNG, WebP and AVIF originals as uploaded and still renders jpeg and avif variants", async () => {
    const encoders = {
      png: (image: Sharp) => image.png(),
      webp: (image: Sharp) => image.webp(),
      avif: (image: Sharp) => image.avif(),
    };
    for (const [format, encode] of Object.entries(encoders)) {
      const data = await encode(sharp({ create: { width: 30, height: 20, channels: 3, background: "#456" } })).toBuffer();
      const response = await POST(request(albumId, `shot-${format}.${format}`, data, `image/${format}`), { params: Promise.resolve({ albumId }) });
      expect(response.status).toBe(201);
      const { photoId } = (await response.json()) as { photoId: string };
      await processMediaJob((await claimJob())!);
      const photo = await db.orm.public.Photo.where({ id: photoId }).include("media").first();
      const original = photo!.media.find((m) => m.role === "original")!;
      expect(original).toMatchObject({ format, storageKey: `pictures/uploads/shot-${format}.${format}`, width: 30, height: 20 });
      expect(await readFile(join(mediaRoot, original.storageKey))).toEqual(data);
      expect(photo!.media.filter((m) => m.role !== "original").map((m) => `${m.role}/${m.format}`).sort()).toEqual(
        ["preview/avif", "preview/jpeg", "thumbnail/avif", "thumbnail/jpeg"],
      );
    }
  });

  // Without Content-Length the size is only known while reading, so the cap must apply mid-stream.
  it("rejects a chunked body that grows past the limit", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 101) return controller.close();
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const chunked = new Request(`http://test/api/albums/${albumId}/photos`, {
      method: "POST",
      headers: { "content-type": "image/jpeg", "x-file-name": "chunked.jpg" },
      body,
      // @ts-expect-error Node's fetch requires duplex for streaming bodies; the type omits it.
      duplex: "half",
    });
    expect((await POST(chunked, { params: Promise.resolve({ albumId }) })).status).toBe(413);
  });

  // Photos outrank albums in path resolution, so a photo named like a subalbum would hide it.
  it("refuses a photo whose path would shadow a subalbum", async () => {
    await db.orm.public.Album.create({ parentId: albumId, slug: "shadow", path: "/uploads/shadow", title: "Shadow" });
    expect((await POST(request(albumId, "shadow.jpg", await jpeg(10, 10)), { params: Promise.resolve({ albumId }) })).status).toBe(409);
    expect(await db.orm.public.Photo.where({ path: "/uploads/shadow" }).first()).toBeNull();
  });

  // Filesystem storage has no direct uploads, so the browser is told to send the file through the server.
  it("answers presign requests with proxy mode on filesystem storage", async () => {
    const ask = (body: unknown) =>
      presign(
        new Request(`http://test/api/albums/${albumId}/photos/presign`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ albumId }) },
      );
    const response = await ask({ filename: "IMG_0009.JPG", contentType: "image/jpeg", size: 1234 });
    expect(await response.json()).toEqual({ mode: "proxy" });
    expect((await ask({ filename: "notes.txt", contentType: "text/plain", size: 5 })).status).toBe(415);
    expect((await ask({ filename: "big.jpg", contentType: "image/jpeg", size: 101 * 1024 * 1024 })).status).toBe(413);
  });

  it("rejects unsupported files and oversized declarations", async () => {
    expect((await POST(request(albumId, "notes.txt", Buffer.from("hello"), "text/plain"), { params: Promise.resolve({ albumId }) })).status).toBe(415);
    const big = new Request(`http://test/api/albums/${albumId}/photos`, {
      method: "POST",
      headers: { "content-type": "image/jpeg", "x-file-name": "big.jpg", "content-length": String(101 * 1024 * 1024) },
      body: new Uint8Array(Buffer.from("x")),
    });
    expect((await POST(big, { params: Promise.resolve({ albumId }) })).status).toBe(413);
  });

  it("replaces a photo with the same name (case-insensitive) instead of rejecting it", async () => {
    const before = await db.orm.public.Photo.where({ path: "/uploads/img-0001" }).include("media").first();
    expect(before?.media.length).toBeGreaterThan(0);
    const beforeStorageKeys = before!.media.map((m) => m.storageKey);
    const reuploader = await db.orm.public.User.create({ sub: "test:reuploader", displayName: "Reuploader" });
    const originalUserId = process.env.TEST_USER_ID;
    process.env.TEST_USER_ID = reuploader.id;
    try {
      // A re-edited/cropped version of the same photo: same name, different pixels.
      const response = await POST(request(albumId, "img_0001.jpg", await jpeg(20, 30)), { params: Promise.resolve({ albumId }) });
      expect(response.status).toBe(201);
      const { photoId, path } = (await response.json()) as { photoId: string; path: string };
      expect(photoId).toBe(before!.id);
      expect(path).toBe("/uploads/img-0001");
    } finally {
      process.env.TEST_USER_ID = originalUserId;
    }

    const after = await db.orm.public.Photo.where({ id: before!.id }).include("media").first();
    expect(after?.createdById).toBe(reuploader.id);
    expect(after?.media.map((m) => m.role)).toEqual(["original"]);
    // The old rendered files are gone from storage, not just superseded in the database - the
    // original's own key is reused (same base, same format), so only the others must be gone.
    for (const key of beforeStorageKeys) {
      if (key === after!.media[0].storageKey) continue;
      expect(await mediaStorage.stat(key)).toBeNull();
    }

    // The worker regenerates every variant fresh from the new original.
    await processMediaJob((await claimJob())!);
    const processed = await db.orm.public.Photo.where({ id: before!.id }).include("media").first();
    expect(processed?.media.map((m) => `${m.role}/${m.format}`).sort()).toEqual(
      ["original/jpeg", "preview/avif", "preview/jpeg", "thumbnail/avif", "thumbnail/jpeg"].sort(),
    );
  });

  it("does not let a new photo's job overwrite an unrelated photo's files after an album is renamed away and its old path reused", async () => {
    const root = await db.orm.public.Album.where({ path: "/" }).first();
    const orig = await db.orm.public.Album.create({ parentId: root!.id, slug: "orig", path: "/orig", title: "Orig" });
    const first = await POST(request(orig.id, "pic.jpg", await jpeg(40, 30)), { params: Promise.resolve({ albumId: orig.id }) });
    expect(first.status).toBe(201);
    const { photoId: firstId } = (await first.json()) as { photoId: string };
    await processMediaJob((await claimJob())!);
    const beforeMove = await db.orm.public.Photo.where({ id: firstId }).include("media").first();
    const originalContent = await readFile(join(mediaRoot, beforeMove!.media.find((m) => m.role === "original")!.storageKey));

    // The album moves away (a rename also changes its own slug, as the edit form always does,
    // to free up the (parentId, slug) pair for the reused path below); its photo's path changes,
    // but its files stay at their original keys.
    await db.orm.public.Album.where({ id: orig.id }).updateFirst({ slug: "moved" });
    await moveAlbumPath(orig.id, "/orig", "/moved");

    // A new album is created at the freed-up path, with a same-named photo. Clearing the
    // redirect that the move recorded mirrors what the createAlbum action itself does.
    await clearRedirect("/orig");
    const reborn = await db.orm.public.Album.create({ parentId: root!.id, slug: "orig", path: "/orig", title: "Orig again" });
    const second = await POST(request(reborn.id, "pic.jpg", await jpeg(40, 30)), { params: Promise.resolve({ albumId: reborn.id }) });
    expect(second.status).toBe(201);
    const { photoId: secondId, path: secondPath } = (await second.json()) as { photoId: string; path: string };
    expect(secondPath).toBe("/orig/pic");
    expect(secondId).not.toBe(firstId);

    const secondJob = await claimJob();
    await processMediaJob(secondJob!);
    // The job must succeed, not collide with the moved photo's still-live media rows.
    expect((await db.orm.public.MediaJob.where({ id: secondJob!.id }).first())?.status).toBe("done");

    const secondPhoto = await db.orm.public.Photo.where({ id: secondId }).include("media").first();
    const movedPhoto = await db.orm.public.Photo.where({ id: firstId }).include("media").first();
    const overlap = secondPhoto!.media.filter((m) =>
      movedPhoto!.media.some((old) => old.storageKey === m.storageKey),
    );
    expect(overlap).toEqual([]);
    // The moved photo's own files were never touched by the new photo's processing.
    const stillOriginal = movedPhoto!.media.find((m) => m.role === "original")!;
    expect(await readFile(join(mediaRoot, stillOriginal.storageKey))).toEqual(originalContent);
  });

  it("returns stranded running jobs to the queue and fails ones out of attempts", async () => {
    const photo = await db.orm.public.Photo.where({ albumId }).first();
    const stale = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    // Attempts count the claim that stranded them, so 1 and 3 are one and three claims made.
    const [young, old, spent] = await db.orm.public.MediaJob.createAll([
      { photoId: photo!.id, status: "running", attempts: 1, startedAt: new Date().toISOString() },
      { photoId: photo!.id, status: "running", attempts: 1, startedAt: stale },
      { photoId: photo!.id, status: "running", attempts: 3, startedAt: stale },
    ]);
    expect(await requeueStrandedJobs()).toEqual({ requeued: 1, failed: 1 });
    const statusOf = async (id: string) => (await db.orm.public.MediaJob.where({ id }).first())!.status;
    expect(await statusOf(young.id)).toBe("running");
    expect(await statusOf(old.id)).toBe("pending");
    expect(await statusOf(spent.id)).toBe("failed");
    await db.orm.public.MediaJob.where((j) => j.id.in([young.id, old.id, spent.id])).deleteAndCount();
  });

  it("cleans up old finished jobs but keeps recent and failed-but-fresh ones", async () => {
    await pool.query(`update v4_media_job set finished_at = now() - interval '8 days' where status = 'done'`);
    const photo = await db.orm.public.Photo.where({ albumId }).first();
    await db.orm.public.MediaJob.create({ photoId: photo!.id, status: "failed", finishedAt: new Date().toISOString(), error: "boom" });
    const done = await db.orm.public.MediaJob.where({ status: "done" }).aggregate((j) => ({ n: j.count() }));
    expect(await cleanupFinishedJobs()).toBe(done.n);
    const remaining = await db.orm.public.MediaJob.select("status").all();
    expect(remaining.map((j) => j.status)).toEqual(["failed"]);
  });

  // A mount gone read-only fails every job alike; the worker must stop instead of working through
  // the queue and failing all of it.
  it("reports a failure caused by the storage as a worker environment error", async () => {
    const response = await POST(request(albumId, "IMG_0100.JPG", await jpeg(40, 30)), { params: Promise.resolve({ albumId }) });
    expect(response.status).toBe(201);
    const readOnly = Object.assign(new Error("EROFS: read-only file system, open 'previews/x.jpg'"), { code: "EROFS" });
    const put = vi.spyOn(mediaStorage, "put").mockRejectedValue(readOnly);
    try {
      const job = (await claimJob())!;
      await expect(processMediaJob(job)).rejects.toBeInstanceOf(WorkerEnvironmentError);
      const recorded = await db.orm.public.MediaJob.where({ id: job.id }).first();
      expect(recorded).toMatchObject({ status: "pending", error: readOnly.message });
      await expect(checkMediaWritable()).rejects.toBe(readOnly);
    } finally {
      put.mockRestore();
    }
    await processMediaJob((await claimJob())!);
    expect(await claimJob()).toBeNull();
  });

  it("leaves no file behind from the storage write check", async () => {
    const put = vi.spyOn(mediaStorage, "put");
    try {
      await checkMediaWritable();
      const [key] = put.mock.calls[0];
      expect(await mediaStorage.stat(key)).toBeNull();
    } finally {
      put.mockRestore();
    }
  });
});
