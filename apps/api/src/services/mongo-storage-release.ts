import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { UTApi } from "uploadthing/server";
import { env } from "../config/env.js";
import { SourceDocument, PdfExport } from "../models/index.js";
import { ApiError } from "../utils/http.js";
import { saveMongoFile, readMongoFile, getMongoFileMetadata, deleteMongoFile } from "./mongo-storage.service.js";
import { runMongoStorageRelease } from "./mongo-storage-release.service.js";

export async function releaseMongoStoredFiles() {
  if (!mongoose.connection.db) throw new Error("storage_rollout_database_unavailable");
  const db = mongoose.connection.db;
  const groups = await Promise.all([SourceDocument, PdfExport].map((model) => model.find({ fileKey: { $exists: true, $ne: "" } }).select("fileKey workspaceId").lean()));
  const references = groups.flat().filter((file) => typeof file.fileKey === "string" && file.fileKey.length > 0).map((file) => ({ key: file.fileKey as string, workspaceId: String(file.workspaceId) }));
  return runMongoStorageRelease(references, {
    async uploadedLegacyKeys() {
      if (!env.UPLOADTHING_TOKEN) throw new Error("storage_rollout_legacy_inventory_token_missing");
      const api = new UTApi({ token: env.UPLOADTHING_TOKEN, logLevel: "Error" });
      const keys = new Set<string>();
      let offset = 0;
      while (true) {
        const page = await api.listFiles({ limit: 500, offset });
        for (const file of page.files) if (file.status === "Uploaded") keys.add(file.key);
        if (!page.hasMore) return keys;
        if (!page.files.length || offset >= 100_000) throw new Error("storage_rollout_listing_incomplete");
        offset += page.files.length;
      }
    },
    async verifyStoredFile(file) {
      try {
        await readMongoFile(file.key, file.workspaceId);
        return true;
      } catch (error) {
        if (!(error instanceof ApiError) || error.statusCode !== 404) throw error;
        // Absence and wrong ownership are different: a cross-workspace record must stop release.
        const key = file.key.slice(6);
        const exists = await db.collection("privateFiles.files").findOne({ _id: new mongoose.mongo.ObjectId(key) }, { projection: { _id: 1 } });
        if (exists) throw new Error("storage_rollout_mongo_workspace_mismatch");
        return false;
      }
    },
    async recordInventory(files) {
      await db.collection("privateStorageReleaseAudits").insertOne({
        createdAt: new Date(), scope: "PaperPilot free private storage switch", provider: "mongodb", files,
      });
    },
    async verifyPrivateProbe() {
      const workspaceId = new mongoose.Types.ObjectId().toHexString();
      const otherWorkspace = new mongoose.Types.ObjectId().toHexString();
      const bytes = Buffer.concat([Buffer.from("PaperPilot private storage probe\n"), randomBytes(32)]);
      const probe = await saveMongoFile(bytes, { workspaceId, fileName: "paperpilot-release-probe.txt", fileType: "text/plain", purpose: "probe" });
      try {
        const stored = await readMongoFile(probe.fileKey, workspaceId);
        if (!stored.equals(bytes)) throw new Error("storage_rollout_private_probe_bytes_mismatch");
        let rejected = false;
        try { await getMongoFileMetadata(probe.fileKey, otherWorkspace); }
        catch (error) {
          if (!(error instanceof ApiError) || error.statusCode !== 404) throw error;
          rejected = true;
        }
        if (!rejected) throw new Error("storage_rollout_private_probe_cross_workspace_access");
      } finally {
        await deleteMongoFile(probe.fileKey, workspaceId);
      }
    },
    async recordAvailability(files) {
      for (const file of files) {
        if (file.storageStatus === "legacy-existing") throw new Error("storage_rollout_legacy_objects_require_private_migration");
        await Promise.all([SourceDocument, PdfExport].map((model) => model.updateMany(
          { fileKey: file.key, workspaceId: file.workspaceId },
          { $set: { storageStatus: file.storageStatus, storageCheckedAt: new Date() } },
        )));
      }
    },
  });
}
