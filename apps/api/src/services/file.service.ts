import { UTApi, type UTFile } from "uploadthing/server";
import { env } from "../config/env.js";
import { PdfExport, SourceDocument } from "../models/index.js";
import { ApiError } from "../utils/http.js";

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
  return verifiedFileAccess(file, async () => {
    await SourceDocument.updateOne({ _id: file._id, fileKey: file.fileKey }, {
      $set: { storageStatus: "missing", storageCheckedAt: new Date() },
    });
  }, "The original study material is no longer available in file storage. Saved extracted text and assessment revisions are preserved.");
}

export async function issuePdfAccess(exportId: string, assignmentId: string, workspaceId: string) {
  const artifact = await PdfExport.findOne({ _id: exportId, assignmentId, workspaceId, status: "completed" });
  if (!artifact?.fileKey) throw new ApiError(404, "PDF export is not available.");
  return verifiedFileAccess(artifact, async () => {
    await PdfExport.updateOne({ _id: artifact._id, fileKey: artifact.fileKey }, {
      $set: { storageStatus: "missing", storageCheckedAt: new Date() },
    });
  }, "This PDF is no longer available in file storage. Prepare a new PDF from the saved assessment revision.");
}

async function verifiedFileAccess(
  file: { fileKey: string; storageStatus?: string }, markMissing: () => Promise<void>, missingMessage: string,
) {
  if (file.storageStatus === "missing") throw new ApiError(410, missingMessage);
  try {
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

export async function deletePrivateFile(fileKey: string) {
  await getUtapi().deleteFiles(fileKey);
}

export async function uploadPrivateFile(
  file: UTFile,
  options?: UploadPrivateFileOptions,
): Promise<UploadedPrivateFile> {
  return getUtapi().uploadFiles(file, options) as Promise<UploadedPrivateFile>;
}
