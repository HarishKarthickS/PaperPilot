export interface StorageReleaseProvider {
  uploadedKeys(): Promise<Set<string>>;
  createPrivateProbe(): Promise<{ key: string; signedUrl: string }>;
  makePrivate(keys: string[]): Promise<void>;
  signedUrl(key: string): Promise<string>;
  recordInventory(files: { key: string; previousAccess: "public" | "private" }[]): Promise<void>;
  status(url: string): Promise<number>;
  removeProbe(key: string): Promise<void>;
}

const denied = new Set([401, 403, 404]);

async function verifyPrivate(key: string, signedUrl: string, provider: StorageReleaseProvider) {
  const unsigned = new URL(signedUrl);
  unsigned.search = "";
  if (!denied.has(await provider.status(unsigned.href))) throw new Error("storage_rollout_unsigned_access_not_denied");
  if (!denied.has(await provider.status(`https://utfs.io/f/${encodeURIComponent(key)}`))) {
    throw new Error("storage_rollout_legacy_unsigned_access_not_denied");
  }
  if (![200, 206].includes(await provider.status(signedUrl))) throw new Error("storage_rollout_signed_access_failed");
}

/** Only files referenced by this application's database may be changed. */
export async function runPrivateStorageRelease(fileKeys: unknown[], provider: StorageReleaseProvider) {
  const keys = [...new Set(fileKeys.filter((key): key is string => typeof key === "string" && key.length > 0))];
  if (keys.length > 10_000) throw new Error("storage_rollout_requires_offline_batch");
  const uploaded = await provider.uploadedKeys();
  if (keys.some((key) => !uploaded.has(key))) throw new Error("storage_rollout_referenced_objects_missing");
  // Establish that private uploads and expiring access work before touching legacy objects.
  const probe = await provider.createPrivateProbe();
  try {
    await verifyPrivate(probe.key, probe.signedUrl, provider);
    const inventory: { key: string; previousAccess: "public" | "private" }[] = [];
    for (const key of keys) {
      const unsigned = new URL(await provider.signedUrl(key));
      unsigned.search = "";
      const status = await provider.status(unsigned.href);
      if (![200, 206].includes(status) && !denied.has(status)) throw new Error("storage_rollout_inventory_access_unknown");
      inventory.push({ key, previousAccess: denied.has(status) ? "private" : "public" });
    }
    await provider.recordInventory(inventory);
    for (let offset = 0; offset < keys.length; offset += 100) {
      const batch = keys.slice(offset, offset + 100);
      await provider.makePrivate(batch);
      for (const key of batch) await verifyPrivate(key, await provider.signedUrl(key), provider);
    }
    return { referencedFiles: keys.length, verifiedPrivateFiles: keys.length, privateProbePassed: true };
  } finally {
    await provider.removeProbe(probe.key);
  }
}
