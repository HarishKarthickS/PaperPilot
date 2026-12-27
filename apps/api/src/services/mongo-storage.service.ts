import mongoose from "mongoose";
import { env } from "../config/env.js";
import { ApiError } from "../utils/http.js";

const { GridFSBucket, ObjectId } = mongoose.mongo;
const BUCKET = "privateFiles";
const LEDGER = "privateFileQuota";
const LEDGER_ID = "private-files-v1";
export const MAX_PRIVATE_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export type MongoFileOptions = { workspaceId: string; fileName: string; fileType: string; purpose: "source" | "pdf" | "probe" };
export type MongoFileMetadata = MongoFileOptions & { fileKey: string; fileSize: number };

function database() {
  if (!mongoose.connection.db || mongoose.connection.readyState !== 1) throw new ApiError(503, "Private file storage is unavailable.");
  return mongoose.connection.db;
}
function workspaceKey(workspaceId: string) {
  if (!/^[a-f\d]{24}$/i.test(workspaceId)) throw new ApiError(400, "Invalid workspace.");
  return workspaceId.toLowerCase();
}
function objectId(fileKey: string) {
  if (!/^mongo:[a-f\d]{24}$/i.test(fileKey)) throw new ApiError(404, "File not found.");
  return new ObjectId(fileKey.slice(6));
}
function ledger() { return database().collection<any>(LEDGER); }

async function initializeQuota() {
  if (await ledger().findOne({ _id: LEDGER_ID }, { projection: { _id: 1 } })) return;
  // Never reset accounting around pre-existing files or interrupted upload chunks.
  if (await database().collection(`${BUCKET}.files`).findOne({}) || await database().collection(`${BUCKET}.chunks`).findOne({})) {
    throw new ApiError(503, "Private storage quota requires operator review.");
  }
  try { await ledger().insertOne({ _id: LEDGER_ID, usedBytes: 0, fileCount: 0, workspaceBytes: {}, workspaceFiles: {}, reservations: {} }); }
  catch (error) { if ((error as { code?: number }).code !== 11000) throw error; }
}

async function reserve(id: string, workspaceId: string, bytes: number) {
  if (bytes > env.MONGO_STORAGE_TOTAL_BYTES || bytes > env.MONGO_STORAGE_WORKSPACE_BYTES) throw new ApiError(413, "Private storage capacity is full.");
  await initializeQuota();
  const workspace = workspaceKey(workspaceId);
  // Both caps and the reservation change in ONE document operation, including across API/worker instances.
  const result = await ledger().updateOne({
    _id: LEDGER_ID,
    usedBytes: { $gte: 0, $lte: env.MONGO_STORAGE_TOTAL_BYTES - bytes },
    fileCount: { $gte: 0, $lt: env.MONGO_STORAGE_TOTAL_FILES },
    $and: [
      { $or: [{ [`workspaceBytes.${workspace}`]: { $exists: false } }, { [`workspaceBytes.${workspace}`]: { $gte: 0, $lte: env.MONGO_STORAGE_WORKSPACE_BYTES - bytes } }] },
      { $or: [{ [`workspaceFiles.${workspace}`]: { $exists: false } }, { [`workspaceFiles.${workspace}`]: { $gte: 0, $lt: env.MONGO_STORAGE_WORKSPACE_FILES } }] },
    ],
    [`reservations.${id}`]: { $exists: false },
  }, {
    $inc: { usedBytes: bytes, fileCount: 1, [`workspaceBytes.${workspace}`]: bytes, [`workspaceFiles.${workspace}`]: 1 },
    $set: { [`reservations.${id}`]: { workspace, bytes } },
  });
  if (!result.modifiedCount) throw new ApiError(413, "Private storage capacity is full. Contact your workspace administrator.");
}

async function release(id: string, workspaceId: string) {
  const workspace = workspaceKey(workspaceId);
  const record = await ledger().findOne({ _id: LEDGER_ID }, { projection: { [`reservations.${id}`]: 1 } });
  const entry = record?.reservations?.[id];
  if (!entry || entry.workspace !== workspace || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) return;
  await ledger().updateOne({ _id: LEDGER_ID, [`reservations.${id}.workspace`]: workspace, [`reservations.${id}.bytes`]: entry.bytes }, {
    $inc: { usedBytes: -entry.bytes, fileCount: -1, [`workspaceBytes.${workspace}`]: -entry.bytes, [`workspaceFiles.${workspace}`]: -1 },
    $unset: { [`reservations.${id}`]: "" },
  });
}

export async function saveMongoFile(buffer: Buffer, options: MongoFileOptions): Promise<MongoFileMetadata> {
  if (!["application/pdf", "text/plain", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(options.fileType) || !["source", "pdf", "probe"].includes(options.purpose)) throw new ApiError(415, "Unsupported private file format.");
  if (!options.fileName || options.fileName.length > 200 || /[\x00-\x1f\x7f\\/]/.test(options.fileName)) throw new ApiError(400, "Invalid private file name.");
  const limit = options.fileType === "text/plain" ? MAX_TEXT_FILE_BYTES : MAX_PRIVATE_FILE_BYTES;
  if (!buffer.length || buffer.length > limit) throw new ApiError(413, "File exceeds the private storage file limit.");
  const workspaceId = workspaceKey(options.workspaceId);
  const bucket = new GridFSBucket(database(), { bucketName: BUCKET });
  const id = new ObjectId();
  await reserve(id.toHexString(), workspaceId, buffer.length);
  const upload = bucket.openUploadStreamWithId(id, options.fileName, { metadata: { workspaceId, fileType: options.fileType, purpose: options.purpose } });
  try {
    await new Promise<void>((resolve, reject) => { upload.once("finish", resolve); upload.once("error", reject); upload.end(buffer); });
    return { ...options, workspaceId, fileKey: `mongo:${id.toHexString()}`, fileSize: buffer.length };
  } catch {
    // Accounting is released only after cleanup succeeds. Interrupted uploads intentionally keep their reservation.
    try { await upload.abort(); await release(id.toHexString(), workspaceId); } catch { /* fail closed */ }
    throw new ApiError(503, "Private file storage is unavailable. Try again shortly.");
  }
}

export async function getMongoFileMetadata(fileKey: string, workspaceId: string): Promise<MongoFileMetadata> {
  const id = objectId(fileKey);
  const workspace = workspaceKey(workspaceId);
  const file = await database().collection(`${BUCKET}.files`).findOne({ _id: id, "metadata.workspaceId": workspace });
  if (!file) throw new ApiError(404, "File not found.");
  if (!Number.isSafeInteger(file.length) || file.length <= 0 || file.length > MAX_PRIVATE_FILE_BYTES ||
      !["application/pdf", "text/plain", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(file.metadata?.fileType) ||
      !["source", "pdf", "probe"].includes(file.metadata?.purpose) || typeof file.filename !== "string") throw new ApiError(503, "Private file metadata is invalid.");
  return { fileKey, workspaceId: workspace, fileName: file.filename, fileType: file.metadata?.fileType, purpose: file.metadata?.purpose, fileSize: file.length };
}

export async function readMongoFile(fileKey: string, workspaceId: string): Promise<Buffer> {
  const metadata = await getMongoFileMetadata(fileKey, workspaceId);
  const stream = new GridFSBucket(database(), { bucketName: BUCKET }).openDownloadStream(objectId(fileKey));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > metadata.fileSize || size > MAX_PRIVATE_FILE_BYTES) { stream.destroy(); throw new ApiError(503, "Private file length is invalid."); }
    chunks.push(chunk);
  }
  if (size !== metadata.fileSize) throw new ApiError(503, "Private file is incomplete.");
  return Buffer.concat(chunks, size);
}

/** Only use for an owned operator probe or a new upload whose database save failed. */
export async function deleteMongoFile(fileKey: string, workspaceId: string): Promise<void> {
  await getMongoFileMetadata(fileKey, workspaceId);
  const id = objectId(fileKey);
  await new GridFSBucket(database(), { bucketName: BUCKET }).delete(id);
  await release(id.toHexString(), workspaceId);
}
