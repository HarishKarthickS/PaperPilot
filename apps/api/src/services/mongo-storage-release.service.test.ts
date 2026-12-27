import { describe, expect, it, vi } from "vitest";
import { runMongoStorageRelease, type MongoStorageReleaseProvider } from "./mongo-storage-release.service.js";
const workspaceId = "111111111111111111111111";
const mongoKey = "mongo:222222222222222222222222";
function fixture() {
  return {
    uploadedLegacyKeys: vi.fn(async () => new Set<string>()),
    verifyStoredFile: vi.fn(async () => true),
    recordInventory: vi.fn(async () => {}),
    verifyPrivateProbe: vi.fn(async () => {}),
    recordAvailability: vi.fn(async () => {}),
  } satisfies MongoStorageReleaseProvider;
}
describe("Mongo private storage release", () => {
  it("audits absent legacy references and preserves their metadata until the private probe passes", async () => {
    const p = fixture();
    await expect(runMongoStorageRelease([{ key: "absent-legacy", workspaceId }], p)).resolves.toMatchObject({ provider: "mongodb", missingFiles: 1, legacyExistingFiles: 0, privateProbePassed: true });
    expect(p.recordInventory).toHaveBeenCalledWith([{ key: "absent-legacy", workspaceId, provider: "uploadthing", storageStatus: "missing" }]);
    expect(p.recordInventory.mock.invocationCallOrder[0]).toBeLessThan(p.verifyPrivateProbe.mock.invocationCallOrder[0]);
    expect(p.verifyPrivateProbe.mock.invocationCallOrder[0]).toBeLessThan(p.recordAvailability.mock.invocationCallOrder[0]);
  });
  it("blocks a storage switch when legacy objects still exist, without changing or deleting them", async () => {
    const p = fixture(); p.uploadedLegacyKeys.mockResolvedValue(new Set(["legacy"]));
    await expect(runMongoStorageRelease([{ key: "legacy", workspaceId }], p)).rejects.toThrow("legacy_objects_require_private_migration:1");
    expect(p.recordInventory).toHaveBeenCalledWith([{ key: "legacy", workspaceId, provider: "uploadthing", storageStatus: "legacy-existing" }]);
    expect(p.verifyPrivateProbe).not.toHaveBeenCalled(); expect(p.recordAvailability).not.toHaveBeenCalled();
  });
  it("does not mark files missing after a failed or partial provider listing", async () => {
    const p = fixture(); p.uploadedLegacyKeys.mockRejectedValue(new Error("listing incomplete"));
    await expect(runMongoStorageRelease([{ key: "legacy", workspaceId }], p)).rejects.toThrow("listing incomplete");
    expect(p.recordInventory).not.toHaveBeenCalled(); expect(p.recordAvailability).not.toHaveBeenCalled();
  });
  it("deduplicates and checks actual Mongo bytes without requiring UploadThing for an all-Mongo database", async () => {
    const p = fixture(); const file = { key: mongoKey, workspaceId };
    await expect(runMongoStorageRelease([file, file], p)).resolves.toMatchObject({ referencedFiles: 1, verifiedPrivateFiles: 1 });
    expect(p.uploadedLegacyKeys).not.toHaveBeenCalled(); expect(p.verifyStoredFile).toHaveBeenCalledExactlyOnceWith(file);
  });
  it("preserves data when a tenant-scoped storage check fails", async () => {
    const p = fixture(); p.verifyStoredFile.mockRejectedValue(new Error("storage unavailable"));
    await expect(runMongoStorageRelease([{ key: mongoKey, workspaceId }], p)).rejects.toThrow("storage unavailable");
    expect(p.recordInventory).not.toHaveBeenCalled(); expect(p.recordAvailability).not.toHaveBeenCalled();
  });
  it("does not change availability when the audit or probe fails", async () => {
    for (const operation of ["recordInventory", "verifyPrivateProbe"] as const) {
      const p = fixture(); p[operation].mockRejectedValue(new Error("required verification failed"));
      await expect(runMongoStorageRelease([], p)).rejects.toThrow("required verification failed");
      expect(p.recordAvailability).not.toHaveBeenCalled();
    }
  });
  it("requires the probe even when a Mongo object is missing and propagates metadata write failures", async () => {
    const p = fixture(); p.verifyStoredFile.mockResolvedValue(false); p.recordAvailability.mockRejectedValue(new Error("metadata unavailable"));
    await expect(runMongoStorageRelease([{ key: mongoKey, workspaceId }], p)).rejects.toThrow("metadata unavailable");
    expect(p.verifyPrivateProbe).toHaveBeenCalled();
    expect(p.recordInventory).toHaveBeenCalledWith([{ key: mongoKey, workspaceId, provider: "mongodb", storageStatus: "missing" }]);
  });
  it("rejects invalid workspace or Mongo references before external work", async () => {
    const p = fixture();
    for (const file of [{ key: mongoKey, workspaceId: "invalid" }, { key: "mongo:invalid", workspaceId }]) {
      await expect(runMongoStorageRelease([file], p)).rejects.toThrow("storage_rollout_invalid");
    }
    expect(p.uploadedLegacyKeys).not.toHaveBeenCalled(); expect(p.recordInventory).not.toHaveBeenCalled();
  });
});
