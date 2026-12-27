import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import request from "supertest";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config/redis.js", () => ({ redis: { ping: vi.fn() }, bullConnection: {} }));
vi.mock("../queues/index.js", () => ({
  generationQueue: { add: vi.fn() }, pdfQueue: { add: vi.fn() }, ragIndexQueue: { add: vi.fn() },
  extractionQueue: { add: vi.fn(), getJob: vi.fn() },
}));

import { env } from "../config/env.js";
import { createApp } from "../app.js";
import { PdfExport, SourceDocument } from "../models/index.js";
import { extractionQueue } from "../queues/index.js";
import { issuePdfAccess, issueSourceFileAccess, readSourceFileBytes } from "./file.service.js";
import { deleteMongoFile, getMongoFileMetadata, readMongoFile, saveMongoFile } from "./mongo-storage.service.js";
import { uploadSourceBytes, validateSourceUploadHeaders } from "./source-upload.service.js";
import { releaseMongoStoredFiles } from "./mongo-storage-release.js";

// Explicitly enabled because this suite starts a real MongoDB binary, rather than mocking atomic writes.
describe.runIf(process.env.PAPERPILOT_TEST_MONGO === "1")("private MongoDB storage integration", () => {
  let server: MongoMemoryServer;
  const actor = { workspaceId: new mongoose.Types.ObjectId().toHexString(), userId: new mongoose.Types.ObjectId().toHexString() };
  const otherWorkspace = new mongoose.Types.ObjectId().toHexString();
  const options = { workspaceId: actor.workspaceId, fileName: "source.txt", fileType: "text/plain", purpose: "source" as const };
  const bearer = () => `Bearer ${jwt.sign({ ...actor, role: "TEACHER" }, env.JWT_ACCESS_SECRET, { expiresIn: "1h" })}`;
  beforeAll(async () => {
    const configuredUri = process.env.PAPERPILOT_MONGO_TEST_URI;
    let uri: string;
    if (configuredUri) {
      const parsed = new URL(configuredUri);
      // This suite drops its database between tests. Never accept remote hosts or a normal application DB.
      if (parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/paperpilot_private_storage_ci(?:_[a-zA-Z0-9_-]+)?$/.test(parsed.pathname)) {
        throw new Error("PAPERPILOT_MONGO_TEST_URI must use loopback and an explicit paperpilot_private_storage_ci disposable database.");
      }
      uri = configuredUri;
    } else {
      server = await MongoMemoryServer.create({ binary: { downloadDir: resolve(process.cwd(), "../../node_modules/.cache/mongodb-binaries") } });
      uri = server.getUri();
    }
    await mongoose.connect(uri);
    env.STORAGE_PROVIDER = "mongodb";
    env.PUBLIC_API_ORIGIN = "http://localhost:4000";
  }, 120_000);
  beforeEach(async () => {
    await mongoose.connection.db!.dropDatabase();
    vi.clearAllMocks();
    vi.mocked(extractionQueue.getJob).mockResolvedValue(undefined);
    vi.mocked(extractionQueue.add).mockResolvedValue({} as never);
    env.MONGO_STORAGE_TOTAL_BYTES = 1024;
    env.MONGO_STORAGE_WORKSPACE_BYTES = 600;
    env.MONGO_STORAGE_TOTAL_FILES = 2000;
    env.MONGO_STORAGE_WORKSPACE_FILES = 100;
  });
  afterAll(async () => { await mongoose.disconnect(); await server?.stop(); });

  it("keeps exact bytes private and rejects another tenant's read, metadata and deletion", async () => {
    const bytes = Buffer.from("Private source bytes");
    const stored = await saveMongoFile(bytes, options);
    expect(stored.fileKey).toMatch(/^mongo:[a-f\d]{24}$/);
    await expect(readMongoFile(stored.fileKey, actor.workspaceId)).resolves.toEqual(bytes);
    await expect(getMongoFileMetadata(stored.fileKey, otherWorkspace)).rejects.toMatchObject({ statusCode: 404 });
    await expect(readMongoFile(stored.fileKey, otherWorkspace)).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteMongoFile(stored.fileKey, otherWorkspace)).rejects.toMatchObject({ statusCode: 404 });
    await expect(readMongoFile(stored.fileKey, actor.workspaceId)).resolves.toEqual(bytes);
  });

  it("atomically caps concurrent uploads across workspaces and retains every committed reservation", async () => {
    const attempts = await Promise.allSettled(Array.from({ length: 30 }, (_, index) => saveMongoFile(Buffer.alloc(100, 65), { ...options, workspaceId: index % 2 ? otherWorkspace : actor.workspaceId })));
    const files = attempts.filter((result) => result.status === "fulfilled");
    expect(files).toHaveLength(10);
    expect(attempts.filter((result) => result.status === "rejected").every((result) => (result as PromiseRejectedResult).reason.statusCode === 413)).toBe(true);
    const ledger = await mongoose.connection.db!.collection<any>("privateFileQuota").findOne({ _id: "private-files-v1" });
    expect(ledger?.usedBytes).toBe(1000);
    expect(Object.values(ledger?.workspaceBytes).every((bytes) => Number(bytes) <= 600)).toBe(true);
    expect(ledger?.fileCount).toBe(10);
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments()).toBe(10);
  });

  it("atomically caps tiny-file counts and releases an owned probe exactly once", async () => {
    env.MONGO_STORAGE_TOTAL_FILES = 3;
    env.MONGO_STORAGE_WORKSPACE_FILES = 2;
    const attempts = await Promise.allSettled(Array.from({ length: 10 }, (_, index) => saveMongoFile(Buffer.from("a"), { ...options, workspaceId: index % 2 ? otherWorkspace : actor.workspaceId })));
    const files = attempts.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    expect(files).toHaveLength(3);
    const file = files[0]!;
    const deletes = await Promise.allSettled([deleteMongoFile(file.fileKey, file.workspaceId), deleteMongoFile(file.fileKey, file.workspaceId)]);
    expect(deletes.some((result) => result.status === "fulfilled")).toBe(true);
    const ledger = await mongoose.connection.db!.collection<any>("privateFileQuota").findOne({ _id: "private-files-v1" });
    expect(ledger?.fileCount).toBe(2);
    expect(ledger?.usedBytes).toBe(2);
    expect(Object.values(ledger?.workspaceFiles).every((count) => Number(count) <= 2)).toBe(true);
  });

  it("enforces the workspace byte cap even with total capacity remaining", async () => {
    const attempts = await Promise.allSettled(Array.from({ length: 20 }, () => saveMongoFile(Buffer.alloc(100, 65), options)));
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(6);
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments()).toBe(6);
    await expect(saveMongoFile(Buffer.alloc(100, 65), { ...options, workspaceId: otherWorkspace })).resolves.toHaveProperty("fileKey");
  });

  it("retains quota when deletion fails and releases it after successful cleanup", async () => {
    const stored = await saveMongoFile(Buffer.from("still present"), options);
    const deletion = vi.spyOn(mongoose.mongo.GridFSBucket.prototype, "delete").mockRejectedValueOnce(new Error("storage unavailable"));
    try { await expect(deleteMongoFile(stored.fileKey, actor.workspaceId)).rejects.toThrow("storage unavailable"); }
    finally { deletion.mockRestore(); }
    const ledger = await mongoose.connection.db!.collection<any>("privateFileQuota").findOne({ _id: "private-files-v1" });
    expect(ledger?.usedBytes).toBe(stored.fileSize);
    expect(ledger?.fileCount).toBe(1);
    await deleteMongoFile(stored.fileKey, actor.workspaceId);
    const cleaned = await mongoose.connection.db!.collection<any>("privateFileQuota").findOne({ _id: "private-files-v1" });
    expect(cleaned?.usedBytes).toBe(0);
    expect(cleaned?.fileCount).toBe(0);
  });

  it("fails closed when quota accounting disappeared around existing bytes", async () => {
    await saveMongoFile(Buffer.from("existing"), options);
    await mongoose.connection.db!.collection("privateFileQuota").deleteMany({});
    await expect(saveMongoFile(Buffer.from("new"), options)).rejects.toMatchObject({ statusCode: 503 });
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments()).toBe(1);
  });

  it("replays the same draft without replacing records, rejects changed bytes, and retries queue failures", async () => {
    vi.mocked(extractionQueue.add).mockRejectedValueOnce(new Error("queue unavailable"));
    const headers = validateSourceUploadHeaders("text/plain", "material.txt", randomUUID());
    const initial = await uploadSourceBytes(Buffer.from("Saved material"), headers, actor);
    expect(initial.extractionStatus).toBe("failed");
    const replay = await uploadSourceBytes(Buffer.from("Saved material"), headers, actor);
    expect(replay).toMatchObject({ sourceDocumentId: initial.sourceDocumentId, extractionStatus: "queued", replay: true });
    await expect(uploadSourceBytes(Buffer.from("Different material"), headers, actor)).rejects.toMatchObject({ statusCode: 409 });
    expect(await SourceDocument.countDocuments()).toBe(1);
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments()).toBe(1);
    const source = await SourceDocument.findById(initial.sourceDocumentId);
    await expect(readSourceFileBytes(source!)).resolves.toEqual(Buffer.from("Saved material"));
  });

  it("deduplicates simultaneous draft retries and does not erase an existing document", async () => {
    const headers = validateSourceUploadHeaders("text/plain", "material.txt", randomUUID());
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => uploadSourceBytes(Buffer.from("Stable material"), headers, actor)));
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    expect(await SourceDocument.countDocuments()).toBe(1);
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments()).toBe(1);
  });

  it("removes only a new failed source's bytes and permits a same-file retry", async () => {
    const headers = validateSourceUploadHeaders("text/plain", "retry.txt", randomUUID());
    const creation = vi.spyOn(SourceDocument, "create").mockRejectedValueOnce(new Error("source validation failed"));
    try { await expect(uploadSourceBytes(Buffer.from("retry material"), headers, actor)).rejects.toThrow("source validation failed"); }
    finally { creation.mockRestore(); }
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments()).toBe(0);
    const quota = await mongoose.connection.db!.collection<any>("privateFileQuota").findOne({ _id: "private-files-v1" });
    expect(quota?.usedBytes).toBe(0);
    const receipts = mongoose.connection.db!.collection<any>("privateUploadReceipts");
    const failed = await receipts.findOne({ state: "failed" });
    expect(failed?.expiresAt).toBeInstanceOf(Date);
    expect(failed?.expiresAt.getTime() - Date.now()).toBeGreaterThan(59 * 60 * 1000);
    const ttl = (await receipts.indexes()).find((index) => index.name === "failed_upload_receipt_expiry");
    expect(ttl?.expireAfterSeconds).toBe(0);
    await expect(uploadSourceBytes(Buffer.from("retry material"), headers, actor)).resolves.toHaveProperty("sourceDocumentId");
    expect(await SourceDocument.countDocuments()).toBe(1);
    expect((await receipts.findOne({ state: "saved" }))?.expiresAt).toBeUndefined();
  });

  it("preserves a source committed before its database acknowledgement was lost", async () => {
    const headers = validateSourceUploadHeaders("text/plain", "acknowledged.txt", randomUUID());
    const original = SourceDocument.create.bind(SourceDocument);
    const creation = vi.spyOn(SourceDocument, "create").mockImplementationOnce(async (...args: any[]) => {
      await original(...args as [any]);
      throw new Error("acknowledgement lost");
    });
    let sourceDocumentId: string;
    try { sourceDocumentId = (await uploadSourceBytes(Buffer.from("committed material"), headers, actor)).sourceDocumentId; }
    finally { creation.mockRestore(); }
    const source = await SourceDocument.findById(sourceDocumentId!);
    await expect(readSourceFileBytes(source!)).resolves.toEqual(Buffer.from("committed material"));
    expect(await SourceDocument.countDocuments()).toBe(1);
  });

  it("bounds authenticated raw uploads, supports cookie auth, and disables UploadThing", async () => {
    const app = createApp();
    expect((await request(app).post("/api/files/upload").set("Content-Type", "text/plain").send("anonymous")).status).toBe(401);
    const send = (content: string, draft = randomUUID()) => request(app).post("/api/files/upload").set("Authorization", bearer()).set("Content-Type", "text/plain").set("X-File-Name", "material.txt").set("X-Source-Draft-Id", draft).send(content);
    const accepted = await send("teacher material");
    expect(accepted.status).toBe(201);
    expect(accepted.body.sourceDocumentId).toBeTruthy();
    const cookie = await request(app).post("/api/files/upload").set("Cookie", `veda_access=${bearer().slice(7)}`).set("Content-Type", "text/plain").set("X-File-Name", "cookie.txt").set("X-Source-Draft-Id", randomUUID()).send("cookie material");
    expect(cookie.status).toBe(201);
    expect((await send("x".repeat(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await send("binary\0document")).status).toBe(415);
    expect((await request(app).post("/api/uploadthing").set("Authorization", bearer())).status).toBe(404);
    expect(await SourceDocument.countDocuments()).toBe(2);
  });

  it("issues five-minute scoped download capabilities only after ownership and denies invalid links", async () => {
    const headers = validateSourceUploadHeaders("text/plain", "Private%20Material.txt", randomUUID());
    const stored = await uploadSourceBytes(Buffer.from("For this workspace only"), headers, actor);
    const access = await issueSourceFileAccess(stored.sourceDocumentId, actor.workspaceId);
    await expect(issueSourceFileAccess(stored.sourceDocumentId, otherWorkspace)).rejects.toMatchObject({ statusCode: 404 });
    const url = new URL(access.url);
    const token = url.searchParams.get("token")!;
    const claims = jwt.decode(token) as jwt.JwtPayload;
    expect(claims.exp! - claims.iat!).toBe(300);
    const app = createApp();
    const valid = await request(app).get(url.pathname + url.search);
    expect(valid.status).toBe(200);
    expect(valid.text).toBe("For this workspace only");
    expect(valid.headers["cache-control"]).toContain("no-store");
    expect((await request(app).get(url.pathname)).status).toBe(401);
    expect((await request(app).get(url.pathname + "?token=invalid")).status).toBe(401);
    expect((await request(app).get(url.pathname.replace(actor.workspaceId, otherWorkspace) + url.search)).status).toBe(401);
    const { exp, iat, aud, iss, ...payload } = claims;
    const expired = jwt.sign(payload, env.JWT_ACCESS_SECRET, { algorithm: "HS256", audience: String(aud), issuer: String(iss), expiresIn: -1 });
    expect((await request(app).get(url.pathname).query({ token: expired })).status).toBe(401);
    const wrongAudience = jwt.sign(payload, env.JWT_ACCESS_SECRET, { audience: "session", issuer: String(iss), expiresIn: 300 });
    expect((await request(app).get(url.pathname).query({ token: wrongAudience })).status).toBe(401);
    await SourceDocument.updateOne({ _id: stored.sourceDocumentId }, { workspaceId: otherWorkspace });
    expect((await request(app).get(url.pathname + url.search)).status).toBe(404);
  });

  it("limits upload attempts per authenticated workspace", async () => {
    const rateActor = { ...actor, workspaceId: new mongoose.Types.ObjectId().toHexString() };
    const token = jwt.sign({ ...rateActor, role: "TEACHER" }, env.JWT_ACCESS_SECRET, { expiresIn: "1h" });
    const app = createApp();
    const attempt = (accessToken: string) => request(app).post("/api/files/upload").set("Authorization", `Bearer ${accessToken}`).set("Content-Type", "text/plain").set("X-File-Name", "material.txt").set("X-Source-Draft-Id", "invalid-draft").send("attempt");
    for (let index = 0; index < 30; index++) expect((await attempt(token)).status).toBe(400);
    expect((await attempt(token)).status).toBe(429);
    const otherToken = jwt.sign({ ...actor, workspaceId: new mongoose.Types.ObjectId().toHexString(), role: "TEACHER" }, env.JWT_ACCESS_SECRET, { expiresIn: "1h" });
    expect((await attempt(otherToken)).status).toBe(400);
    expect(await SourceDocument.countDocuments()).toBe(0);
  });

  it("keeps student and teacher PDF capabilities scoped to their exact export and assignment", async () => {
    const assignmentId = new mongoose.Types.ObjectId();
    const revisionId = new mongoose.Types.ObjectId();
    const app = createApp();
    for (const variant of ["student", "teacher"]) {
      const bytes = Buffer.from(`%PDF-1.7 ${variant} private bytes`);
      const file = await saveMongoFile(bytes, { ...options, fileName: `${variant}.pdf`, fileType: "application/pdf", purpose: "pdf" });
      const artifact = await PdfExport.create({ ...actor, requestedBy: actor.userId, assignmentId, revisionId, variant, template: "modern", status: "completed", fileKey: file.fileKey, fileName: file.fileName });
      await expect(issuePdfAccess(artifact.id, new mongoose.Types.ObjectId().toHexString(), actor.workspaceId)).rejects.toMatchObject({ statusCode: 404 });
      await expect(issuePdfAccess(artifact.id, assignmentId.toHexString(), otherWorkspace)).rejects.toMatchObject({ statusCode: 404 });
      const link = new URL((await issuePdfAccess(artifact.id, assignmentId.toHexString(), actor.workspaceId)).url);
      const response = await request(app).get(link.pathname + link.search);
      expect(response.status).toBe(200);
      expect(response.body).toEqual(bytes);
      expect(response.headers["content-disposition"]).toContain(`${variant}.pdf`);
    }
  });

  it("runs the actual MongoDB release gate while preserving source history and restoring probe quota", async () => {
    const bytes = Buffer.from("Existing private source material");
    const source = await uploadSourceBytes(bytes, validateSourceUploadHeaders("text/plain", "preserved.txt", randomUUID()), actor);
    await SourceDocument.updateOne({ _id: source.sourceDocumentId }, { $set: { extractionStatus: "completed", extractedText: "Previously saved extracted text" } });
    const before = await SourceDocument.findById(source.sourceDocumentId).lean();
    const quotaBefore = await mongoose.connection.db!.collection<any>("privateFileQuota").findOne({ _id: "private-files-v1" });
    const legacyToken = env.UPLOADTHING_TOKEN;
    env.UPLOADTHING_TOKEN = undefined;
    try {
      await expect(releaseMongoStoredFiles()).resolves.toMatchObject({ provider: "mongodb", referencedFiles: 1, verifiedPrivateFiles: 1, missingFiles: 0, legacyExistingFiles: 0, privateProbePassed: true });
    } finally { env.UPLOADTHING_TOKEN = legacyToken; }
    const after = await SourceDocument.findById(source.sourceDocumentId).lean();
    expect(after).toMatchObject({ fileKey: before!.fileKey, sourceDraftId: before!.sourceDraftId, extractedText: "Previously saved extracted text", extractionStatus: "completed", storageStatus: "available", storageCheckedAt: expect.any(Date) });
    await expect(readMongoFile(after!.fileKey, actor.workspaceId)).resolves.toEqual(bytes);
    expect(await SourceDocument.countDocuments()).toBe(1);
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments()).toBe(1);
    expect(await mongoose.connection.db!.collection("privateFiles.files").countDocuments({ "metadata.purpose": "probe" })).toBe(0);
    const audit = await mongoose.connection.db!.collection("privateStorageReleaseAudits").findOne({ provider: "mongodb" });
    expect(audit?.files).toEqual([{ key: before!.fileKey, workspaceId: actor.workspaceId, provider: "mongodb", storageStatus: "available" }]);
    const quotaAfter = await mongoose.connection.db!.collection<any>("privateFileQuota").findOne({ _id: "private-files-v1" });
    expect(quotaAfter?.usedBytes).toBe(quotaBefore?.usedBytes);
    expect(quotaAfter?.fileCount).toBe(quotaBefore?.fileCount);
    expect(quotaAfter?.reservations).toEqual(quotaBefore?.reservations);
  });
});
