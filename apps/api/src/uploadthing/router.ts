import { createUploadthing, type FileRouter } from "uploadthing/express";
import { UploadThingError } from "uploadthing/server";
import { z } from "zod";
import { env } from "../config/env.js";
import { verifyAccessToken } from "../services/auth.service.js";
import { SourceDocument } from "../models/index.js";
import { extractionQueue } from "../queues/index.js";
import { deletePrivateFile } from "../services/file.service.js";
import { wakeWorker } from "../services/worker-wakeup.service.js";

const f = createUploadthing();

export const uploadRouter: FileRouter = {
  studyMaterial: f({
    pdf: { maxFileSize: "16MB", maxFileCount: 1, acl: "private" },
    text: { maxFileSize: "2MB", maxFileCount: 1, acl: "private" },
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
      maxFileSize: "16MB",
      maxFileCount: 1,
      acl: "private",
    },
  }, { awaitServerData: false })
    .input(z.object({ sourceDraftId: z.string().min(1) }))
    .middleware(async ({ req, input }) => {
      if (!env.UPLOADTHING_TOKEN) {
        throw new UploadThingError("File uploads are not configured. Add UPLOADTHING_TOKEN to .env.");
      }

      const token = (req.cookies?.["veda_access"] as string | undefined) ||
                    req.headers.authorization?.replace(/^Bearer\s/i, "");
      if (!token) throw new UploadThingError("Please sign in before uploading.");
      const claims = verifyAccessToken(token);
      return { sourceDraftId: input.sourceDraftId, userId: claims.userId, workspaceId: claims.workspaceId };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      if (file.size > 10 * 1024 * 1024) {
        await deletePrivateFile(file.key);
        throw new UploadThingError("Study material must not exceed 10MB.");
      }
      const existing = await SourceDocument.findOne({
        workspaceId: metadata.workspaceId,
        uploadedBy: metadata.userId,
        $or: [
          { fileKey: file.key },
          { sourceDraftId: metadata.sourceDraftId, assignmentId: { $exists: false } },
        ],
      });
      if (existing?.fileKey === file.key) {
        return { sourceDocumentId: existing.id, extractionStatus: existing.extractionStatus };
      }
      if (existing) {
        // A late provider callback must never replace or delete an earlier source on the same draft.
        await deletePrivateFile(file.key);
        throw new UploadThingError("This draft already has a document. Start a new draft to change files.");
      }
      const source = await SourceDocument.create({
        workspaceId: metadata.workspaceId,
        uploadedBy: metadata.userId,
        sourceDraftId: metadata.sourceDraftId,
        fileKey: file.key,
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
      });
      try {
        await extractionQueue.add("extract", { sourceDocumentId: source.id }, { jobId: source.id, attempts: 2 });
        void wakeWorker();
      } catch {
        await SourceDocument.findOneAndUpdate({ _id: source.id, extractionStatus: "queued" }, {
          extractionStatus: "failed",
          extractionError: "Could not start document analysis.",
        });
      }
      return { sourceDocumentId: source.id, extractionStatus: source.extractionStatus };
    }),
};
