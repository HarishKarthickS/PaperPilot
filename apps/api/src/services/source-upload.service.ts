import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { z } from "zod";
import { env } from "../config/env.js";
import { SourceDocument } from "../models/index.js";
import { extractionQueue } from "../queues/index.js";
import { ApiError } from "../utils/http.js";
import { deleteMongoFile, MAX_PRIVATE_FILE_BYTES, MAX_TEXT_FILE_BYTES, saveMongoFile } from "./mongo-storage.service.js";
import { wakeWorker } from "./worker-wakeup.service.js";

type Actor = { userId: string; workspaceId: string };
const TYPES: Record<string, string> = { "application/pdf": ".pdf", "text/plain": ".txt", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx" };

export function validateSourceUploadHeaders(fileType: string | undefined, encodedName: string | undefined, draftId: string | undefined) {
  if (env.STORAGE_PROVIDER !== "mongodb") throw new ApiError(503, "Private uploads are not enabled.");
  const type = fileType?.split(";", 1)[0]?.trim().toLowerCase() || "";
  if (!TYPES[type]) throw new ApiError(415, "Upload a PDF, plain text, or DOCX document.");
  let fileName = "";
  try { fileName = decodeURIComponent(encodedName || ""); } catch { throw new ApiError(400, "Invalid file name."); }
  if (!fileName || fileName.length > 200 || /[\x00-\x1f\x7f\\/]/.test(fileName) || !fileName.toLowerCase().endsWith(TYPES[type]!)) throw new ApiError(400, "The file name must match its document type.");
  if (!z.string().uuid().safeParse(draftId).success) throw new ApiError(400, "A valid upload draft ID is required.");
  return { fileType: type, fileName, sourceDraftId: draftId!, limit: type === "text/plain" ? MAX_TEXT_FILE_BYTES : MAX_PRIVATE_FILE_BYTES };
}

function validateBytes(bytes: Buffer, fileType: string) {
  if (fileType === "application/pdf" && !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new ApiError(415, "The uploaded document is not a PDF.");
  if (fileType.includes("wordprocessingml") && !bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw new ApiError(415, "The uploaded document is not a DOCX archive.");
  if (fileType === "text/plain") {
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new ApiError(415, "Plain text documents must use UTF-8."); }
    if (bytes.includes(0)) throw new ApiError(415, "The uploaded document is not plain text.");
  }
}

async function enqueue(source: any) {
  if (!["queued", "failed"].includes(source.extractionStatus)) return;
  try {
    const job = await extractionQueue.getJob(source.id);
    if (job) {
      if (await job.getState() === "failed") await job.retry();
    } else {
      await extractionQueue.add("extract", { sourceDocumentId: source.id }, { jobId: source.id, attempts: 2, backoff: { type: "exponential", delay: 1000 } });
    }
    void wakeWorker();
    await SourceDocument.updateOne({ _id: source._id, extractionStatus: "failed" }, { $set: { extractionStatus: "queued" }, $unset: { extractionError: "" } });
    if (source.extractionStatus === "failed") source.extractionStatus = "queued";
  } catch {
    await SourceDocument.updateOne({ _id: source._id, extractionStatus: "queued" }, { $set: { extractionStatus: "failed", extractionError: "Document analysis could not start. Retry this upload to try again." } });
    source.extractionStatus = "failed";
  }
}

export async function uploadSourceBytes(bytes: Buffer, headers: ReturnType<typeof validateSourceUploadHeaders>, actor: Actor) {
  if (!bytes.length || bytes.length > headers.limit) throw new ApiError(413, "Study material exceeds the file size limit.");
  validateBytes(bytes, headers.fileType);
  const db = mongoose.connection.db;
  if (!db) throw new ApiError(503, "Private file storage is unavailable.");
  const receipts = db.collection<any>("privateUploadReceipts");
  // Only abandoned FAILED attempts receive expiresAt. Saved/pending idempotency records never expire.
  await receipts.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "failed_upload_receipt_expiry" });
  const receiptKey = `${actor.workspaceId}:${actor.userId}:${headers.sourceDraftId}`;
  const fingerprint = createHash("sha256").update(bytes).update("\0").update(headers.fileName).update("\0").update(headers.fileType).digest("hex");
  let sourceId = new mongoose.Types.ObjectId();
  let claimed = false;
  try {
    await receipts.insertOne({ _id: receiptKey, fingerprint, sourceId, state: "uploading", createdAt: new Date() });
    claimed = true;
  } catch (error) { if ((error as { code?: number }).code !== 11000) throw error; }
  if (!claimed) {
    const existing = await receipts.findOne({ _id: receiptKey });
    if (existing?.fingerprint !== fingerprint) throw new ApiError(409, "This draft already has another document. Start a new draft to change files.");
    const source = await SourceDocument.findOne({ _id: existing.sourceId, workspaceId: actor.workspaceId, uploadedBy: actor.userId });
    if (source) { await enqueue(source); return { sourceDocumentId: source.id, extractionStatus: source.extractionStatus, replay: true }; }
    const retry = await receipts.updateOne({ _id: receiptKey, state: "failed", fingerprint }, { $set: { state: "uploading" }, $unset: { expiresAt: "" } });
    if (!retry.modifiedCount) throw new ApiError(409, "This upload is still being saved. Retry shortly with the same draft.");
    sourceId = existing.sourceId;
  }
  let fileKey: string | undefined;
  let saved = false;
  try {
    const file = await saveMongoFile(bytes, { workspaceId: actor.workspaceId, fileName: headers.fileName, fileType: headers.fileType, purpose: "source" });
    fileKey = file.fileKey;
    const source = await SourceDocument.create({ _id: sourceId, workspaceId: actor.workspaceId, uploadedBy: actor.userId, sourceDraftId: headers.sourceDraftId, fileKey, fileName: headers.fileName, fileType: headers.fileType, fileSize: bytes.length, storageStatus: "available", storageCheckedAt: new Date() });
    saved = true;
    await receipts.updateOne({ _id: receiptKey }, { $set: { state: "saved" }, $unset: { expiresAt: "" } });
    await enqueue(source);
    return { sourceDocumentId: source.id, extractionStatus: source.extractionStatus, replay: false };
  } catch (error) {
    if (!saved) {
      // A lost database acknowledgement can follow a committed insert. Confirm absence before deleting bytes.
      const recorded = await SourceDocument.findOne({ _id: sourceId, workspaceId: actor.workspaceId, uploadedBy: actor.userId, fileKey });
      if (recorded) {
        await receipts.updateOne({ _id: receiptKey }, { $set: { state: "saved" }, $unset: { expiresAt: "" } });
        await enqueue(recorded);
        return { sourceDocumentId: recorded.id, extractionStatus: recorded.extractionStatus, replay: true };
      }
      let cleanupConfirmed = !fileKey;
      if (fileKey) { try { await deleteMongoFile(fileKey, actor.workspaceId); cleanupConfirmed = true; } catch { /* retain reservation and receipt when cleanup is uncertain */ } }
      await receipts.updateOne({ _id: receiptKey }, {
        $set: cleanupConfirmed ? { state: "failed", expiresAt: new Date(Date.now() + 60 * 60 * 1000) } : { state: "cleanup-required", fileKey },
      });
    }
    throw error;
  }
}
