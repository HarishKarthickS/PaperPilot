export interface MongoStorageReference { key: string; workspaceId: string }
export interface MongoStorageInventory extends MongoStorageReference {
  provider: "mongodb" | "uploadthing";
  storageStatus: "available" | "missing" | "legacy-existing";
}
export interface MongoStorageReleaseProvider {
  uploadedLegacyKeys(): Promise<Set<string>>;
  verifyStoredFile(file: MongoStorageReference): Promise<boolean>;
  recordInventory(files: MongoStorageInventory[]): Promise<void>;
  verifyPrivateProbe(): Promise<void>;
  recordAvailability(files: MongoStorageInventory[]): Promise<void>;
}

/** A change of storage must not silently leave referenced legacy objects public. */
export async function runMongoStorageRelease(references: MongoStorageReference[], provider: MongoStorageReleaseProvider) {
  if (references.length > 10_000) throw new Error("storage_rollout_requires_offline_batch");
  const unique = new Map<string, MongoStorageReference>();
  for (const file of references) {
    if (!file.key || !/^[a-f\d]{24}$/i.test(file.workspaceId)) throw new Error("storage_rollout_invalid_reference");
    if (file.key.startsWith("mongo:") && !/^mongo:[a-f\d]{24}$/i.test(file.key)) throw new Error("storage_rollout_invalid_mongo_reference");
    unique.set(`${file.workspaceId}:${file.key}`, file);
  }
  const files = [...unique.values()];
  const hasLegacy = files.some((file) => !file.key.startsWith("mongo:"));
  // Await the complete provider listing; failures cannot classify records as missing.
  const uploaded = hasLegacy ? await provider.uploadedLegacyKeys() : new Set<string>();
  const inventory: MongoStorageInventory[] = [];
  for (const file of files) {
    if (file.key.startsWith("mongo:")) {
      const exists = await provider.verifyStoredFile(file);
      inventory.push({ ...file, provider: "mongodb", storageStatus: exists ? "available" : "missing" });
    } else {
      inventory.push({ ...file, provider: "uploadthing", storageStatus: uploaded.has(file.key) ? "legacy-existing" : "missing" });
    }
  }
  // Save the original references privately before any availability metadata changes.
  await provider.recordInventory(inventory);
  const legacyExisting = inventory.filter((file) => file.storageStatus === "legacy-existing").length;
  if (legacyExisting) throw new Error(`storage_rollout_legacy_objects_require_private_migration:${legacyExisting}`);
  await provider.verifyPrivateProbe();
  await provider.recordAvailability(inventory);
  return {
    provider: "mongodb", referencedFiles: inventory.length,
    missingFiles: inventory.filter((file) => file.storageStatus === "missing").length,
    verifiedPrivateFiles: inventory.filter((file) => file.storageStatus === "available").length,
    legacyExistingFiles: 0, privateProbePassed: true,
  };
}
