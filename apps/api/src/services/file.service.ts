import { UTApi, type UTFile } from "uploadthing/server";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { PdfExport, SourceDocument } from "../models/index.js";
import { ApiError } from "../utils/http.js";
import { getMongoFileMetadata, readMongoFile } from "./mongo-storage.service.js";

type UploadPrivateFileOptions = {
  acl?: "private" | "public-read";
  contentDisposition?: "inline" | "attachment";
  concurrency?: number;
  signal?: AbortSignal;
};

type UploadedPrivateFile = {
  data: {
    key: string;
    url: string;
    appUrl: string;
    ufsUrl: string;
    lastModified: number;
    name: string;
    size: number;
    type: string;
    customId: string | null;
    fileHash: string;
  } | null;
  error: {
    code?: string;
    message?: string;
  } | null;
};

const FILE_ACCESS_SECONDS = 5 * 60;

function getUtapi() {
  if (!env.UPLOADTHING_TOKEN) {
    throw new ApiError(503, "File storage is not configured. Add UPLOADTHING_TOKEN to .env.");
  }

  return new UTApi({ token: env.UPLOADTHING_TOKEN });
}

export async function issueSourceFileAccess(fileId: string, workspaceId: string) {
  const file = await SourceDocument.findOne({ _id: fileId, workspaceId });
  if (!file) throw new ApiError(404, "File not found.");
  return verifiedFileAccess(file, workspaceId, { kind: "source", id: String(file._id) }, async () => {
    await SourceDocument.updateOne({ _id: file._id, fileKey: file.fileKey }, {
      $set: { storageStatus: "missing", storageCheckedAt: new Date() },
    });
  }, "The original study material is no longer available in file storage. Saved extracted text and assessment revisions are preserved.");
}

export async function issuePdfAccess(exportId: string, assignmentId: string, workspaceId: string) {
  const artifact = await PdfExport.findOne({ _id: exportId, assignmentId, workspaceId, status: "completed" });
  if (!artifact?.fileKey) throw new ApiError(404, "PDF export is not available.");
  return verifiedFileAccess(artifact, workspaceId, { kind: "pdf", id: String(artifact._id), assignmentId }, async () => {
    await PdfExport.updateOne({ _id: artifact._id, fileKey: artifact.fileKey }, {
      $set: { storageStatus: "missing", storageCheckedAt: new Date() },
    });
  }, "This PDF is no longer available in file storage. Prepare a new PDF from the saved assessment revision.");
}

async function verifiedFileAccess(
  file: { fileKey: string; storageStatus?: string }, workspaceId: string,
  reference: { kind: "source" | "pdf"; id: string; assignmentId?: string }, markMissing: () => Promise<void>, missingMessage: string,
) {
  if (file.storageStatus === "missing") throw new ApiError(410, missingMessage);
  try {
    if (file.fileKey.startsWith("mongo:")) {
      try { await getMongoFileMetadata(file.fileKey, workspaceId); }
      catch (error) {
        if (error instanceof ApiError && error.statusCode === 404) { await markMissing(); throw new ApiError(410, missingMessage); }
        throw error;
      }
      const token = jwt.sign({ fileKey: file.fileKey, workspaceId, ...reference }, env.JWT_ACCESS_SECRET, {
        algorithm: "HS256", audience: "paperpilot-private-file", issuer: "paperpilot-api", expiresIn: FILE_ACCESS_SECONDS,
      });
      const url = new URL(`/api/files/private/${encodeURIComponent(workspaceId)}/${encodeURIComponent(file.fileKey)}`, env.PUBLIC_API_ORIGIN);
      url.searchParams.set("token", token);
      return { url: url.toString(), ufsUrl: url.toString() };
    }
    // Signing a key does not prove its object exists. Check the signed object before returning a download.
    const { ufsUrl } = await getUtapi().generateSignedURL(file.fileKey, { expiresIn: FILE_ACCESS_SECONDS });
    const response = await fetch(ufsUrl, { headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(20_000) });
    const status = response.status;
    await response.body?.cancel();
    if (status === 404 || status === 410) {
      await markMissing();
      throw new ApiError(410, missingMessage);
    }
    if (status !== 200 && status !== 206) throw new ApiError(503, "File storage access could not be verified. Try again shortly.");
    return { url: ufsUrl, ufsUrl };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Provider failures and denied access are not evidence that the object was deleted.
    throw new ApiError(503, "File storage access could not be verified. Try again shortly.");
  }
}

export async function readSignedMongoFile(fileKey: string, workspaceId: string, token: unknown) {
  if (typeof token !== "string" || token.length > 4096) throw new ApiError(401, "A valid file access link is required.");
  let claims: jwt.JwtPayload;
  try {
    const verified = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ["HS256"], audience: "paperpilot-private-file", issuer: "paperpilot-api" });
    if (typeof verified === "string") throw new Error("Invalid claims");
    claims = verified;
    if (claims.fileKey !== fileKey || claims.workspaceId !== workspaceId || !Number.isInteger(claims.exp) || !["source", "pdf"].includes(claims.kind)) throw new Error("Invalid scope");
  } catch { throw new ApiError(401, "This file access link is invalid or has expired."); }
  const filter = { _id: claims.id, fileKey, workspaceId, storageStatus: { $ne: "missing" } };
  const owned = claims.kind === "source"
    ? await SourceDocument.findOne(filter)
    : await PdfExport.findOne({ ...filter, assignmentId: claims.assignmentId, status: "completed" });
  if (!owned) throw new ApiError(404, "File not found.");
  const metadata = await getMongoFileMetadata(fileKey, workspaceId);
  return { ...metadata, bytes: await readMongoFile(fileKey, workspaceId) };
}

export async function readSourceFileBytes(file: { id: string; fileKey: string; workspaceId: { toString(): string } }) {
  if (file.fileKey.startsWith("mongo:")) return readMongoFile(file.fileKey, file.workspaceId.toString());
  const signed = await issueSourceFileAccess(file.id, file.workspaceId.toString());
  const response = await fetch(signed.ufsUrl, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new ApiError(503, "Uploaded file could not be read.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > 10 * 1024 * 1024) { await response.body?.cancel().catch(() => {}); throw new ApiError(413, "Uploaded file exceeds the file limit."); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}

export async function deletePrivateFile(fileKey: string) {
  await getUtapi().deleteFiles(fileKey);
}

export async function uploadPrivateFile(
  file: UTFile,
  options?: UploadPrivateFileOptions,
): Promise<UploadedPrivateFile> {
  if (env.STORAGE_PROVIDER === "mongodb") throw new ApiError(503, "External uploads are disabled for private MongoDB storage.");
  return getUtapi().uploadFiles(file, options) as Promise<UploadedPrivateFile>;
}
