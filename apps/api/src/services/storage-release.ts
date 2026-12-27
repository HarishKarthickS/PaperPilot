import { UTApi, UTFile } from "uploadthing/server";
import mongoose from "mongoose";
import { env } from "../config/env.js";
import { PdfExport, SourceDocument } from "../models/index.js";
import { runPrivateStorageRelease } from "./storage-release.service.js";

export async function releaseStoredFiles() {
  if (env.STORAGE_PROVIDER === "mongodb") {
    const { releaseMongoStoredFiles } = await import("./mongo-storage-release.js");
    return releaseMongoStoredFiles();
  }
  if (!env.UPLOADTHING_TOKEN) throw new Error("storage_rollout_token_missing");
  const api = new UTApi({ token: env.UPLOADTHING_TOKEN, logLevel: "Error" });
  const [sources, exports] = await Promise.all([SourceDocument.distinct("fileKey"), PdfExport.distinct("fileKey")]);
  return runPrivateStorageRelease([...sources, ...exports], {
    async uploadedKeys() {
      const keys = new Set<string>();
      let offset = 0;
      while (true) {
        const page = await api.listFiles({ limit: 500, offset });
        for (const file of page.files) if (file.status === "Uploaded") keys.add(file.key);
        if (!page.hasMore) break;
        if (!page.files.length || offset >= 100_000) throw new Error("storage_rollout_listing_incomplete");
        offset += page.files.length;
      }
      return keys;
    },
    async createPrivateProbe() {
      const result = await api.uploadFiles(new UTFile(["PaperPilot private storage rollout check"], "paperpilot-release-probe.txt"), { acl: "private" });
      if (!result.data || result.error) throw new Error("storage_rollout_private_upload_failed");
      const { ufsUrl } = await api.generateSignedURL(result.data.key, { expiresIn: 300 });
      return { key: result.data.key, signedUrl: ufsUrl };
    },
    async makePrivate(keys) {
      if (!(await api.updateACL(keys, "private")).success) throw new Error("storage_rollout_acl_update_failed");
    },
    async signedUrl(key) { return (await api.generateSignedURL(key, { expiresIn: 300 })).ufsUrl; },
    async recordInventory(files) {
      if (!mongoose.connection.db) throw new Error("storage_rollout_database_unavailable");
      // Keep the permission inventory in the existing private database, not logs or source control.
      await mongoose.connection.db.collection("privateStorageReleaseAudits").insertOne({
        createdAt: new Date(), scope: "PaperPilot referenced source and export objects", files,
      });
    },
    async recordAvailability(files) {
      // Update metadata only. Keep extracted text, revisions, file keys and export history intact.
      for (const storageStatus of ["available", "missing"] as const) {
        const keys = files.filter((file) => file.storageStatus === storageStatus).map((file) => file.key);
        if (!keys.length) continue;
        await Promise.all([SourceDocument, PdfExport].map((model) => model.updateMany(
          { fileKey: { $in: keys } }, { $set: { storageStatus, storageCheckedAt: new Date() } },
        )));
      }
    },
    async status(url) {
      const response = await fetch(url, { headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(20_000) });
      const status = response.status;
      await response.body?.cancel();
      return status;
    },
    async removeProbe(key) {
      if (!(await api.deleteFiles(key)).success) throw new Error("storage_rollout_probe_cleanup_failed");
    },
  });
}
