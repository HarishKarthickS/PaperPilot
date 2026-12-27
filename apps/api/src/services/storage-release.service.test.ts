import { describe, expect, it, vi } from "vitest";
import { runPrivateStorageRelease, type StorageInventoryFile, type StorageReleaseProvider } from "./storage-release.service.js";

function fixture() {
  return {
    uploadedKeys: vi.fn(async () => new Set(["source", "export", "unrelated"])),
    createPrivateProbe: vi.fn(async () => ({ key: "probe", signedUrl: "https://app.ufs.sh/f/probe?signature=fixture" })),
    makePrivate: vi.fn(async (_keys: string[]) => {}),
    signedUrl: vi.fn(async (key: string) => `https://app.ufs.sh/f/${key}?signature=fixture`),
    recordInventory: vi.fn(async (_files: StorageInventoryFile[]) => {}),
    recordAvailability: vi.fn(async (_files: StorageInventoryFile[]) => {}),
    status: vi.fn(async (url: string) => url.includes("signature=") ? 200 : 403),
    removeProbe: vi.fn(async (_key: string) => {}),
  } satisfies StorageReleaseProvider;
}

describe("private storage rollout", () => {
  it("migrates unique referenced files, verifies access, and leaves unrelated objects alone", async () => {
    const provider = fixture();
    await expect(runPrivateStorageRelease(["source", "source", "export"], provider)).resolves.toMatchObject({ verifiedPrivateFiles: 2 });
    expect(provider.makePrivate).toHaveBeenCalledWith(["source", "export"]);
    expect(provider.recordInventory).toHaveBeenCalledWith([{ key: "source", storageStatus: "available", previousAccess: "private" }, { key: "export", storageStatus: "available", previousAccess: "private" }]);
    expect(provider.recordInventory.mock.invocationCallOrder[0]).toBeLessThan(provider.makePrivate.mock.invocationCallOrder[0]);
    expect(provider.status).toHaveBeenCalledWith("https://utfs.io/f/source");
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("privately inventories missing references and migrates only existing objects after inventory", async () => {
    const provider = fixture();
    await expect(runPrivateStorageRelease(["source", "missing", "missing"], provider)).resolves.toEqual({
      referencedFiles: 2, missingFiles: 1, verifiedPrivateFiles: 1, privateProbePassed: true,
    });
    expect(provider.recordInventory).toHaveBeenCalledWith([
      { key: "missing", storageStatus: "missing", previousAccess: null },
      { key: "source", storageStatus: "available", previousAccess: "private" },
    ]);
    expect(provider.recordAvailability).toHaveBeenCalledWith(provider.recordInventory.mock.calls[0][0]);
    expect(provider.recordInventory.mock.invocationCallOrder[0]).toBeLessThan(provider.recordAvailability.mock.invocationCallOrder[0]);
    expect(provider.recordAvailability.mock.invocationCallOrder[0]).toBeLessThan(provider.makePrivate.mock.invocationCallOrder[0]);
    expect(provider.makePrivate).toHaveBeenCalledExactlyOnceWith(["source"]);
    expect(provider.signedUrl).not.toHaveBeenCalledWith("missing");
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("still requires a working private probe when all referenced objects are missing", async () => {
    const provider = fixture();
    provider.status.mockResolvedValue(200);
    await expect(runPrivateStorageRelease(["missing"], provider)).rejects.toThrow("unsigned_access_not_denied");
    expect(provider.recordAvailability).not.toHaveBeenCalled();
    expect(provider.makePrivate).not.toHaveBeenCalled();
  });
  it("completes an all-missing inventory only after verifying the private probe", async () => {
    const provider = fixture();
    await expect(runPrivateStorageRelease(["missing"], provider)).resolves.toMatchObject({ missingFiles: 1, verifiedPrivateFiles: 0, privateProbePassed: true });
    expect(provider.recordInventory).toHaveBeenCalledExactlyOnceWith([{ key: "missing", storageStatus: "missing", previousAccess: null }]);
    expect(provider.makePrivate).not.toHaveBeenCalled();
    expect(provider.signedUrl).not.toHaveBeenCalled();
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("fails before legacy changes if the new private probe is publicly readable", async () => {
    const provider = fixture();
    provider.status.mockResolvedValue(200);
    await expect(runPrivateStorageRelease(["source"], provider)).rejects.toThrow("unsigned_access_not_denied");
    expect(provider.makePrivate).not.toHaveBeenCalled();
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("does not report success when a migrated file cannot be opened by its signed link", async () => {
    const provider = fixture();
    provider.status.mockImplementation(async (url) => url.includes("/source?") ? 403 : url.includes("signature=") ? 200 : 403);
    await expect(runPrivateStorageRelease(["source"], provider)).rejects.toThrow("signed_access_failed");
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("leaves legacy permissions alone if saving the inventory fails", async () => {
    const provider = fixture();
    provider.recordInventory.mockRejectedValue(new Error("database unavailable"));
    await expect(runPrivateStorageRelease(["source"], provider)).rejects.toThrow("database unavailable");
    expect(provider.makePrivate).not.toHaveBeenCalled();
    expect(provider.recordAvailability).not.toHaveBeenCalled();
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("fails before ACL updates if availability metadata cannot be saved", async () => {
    const provider = fixture();
    provider.recordAvailability.mockRejectedValue(new Error("database unavailable"));
    await expect(runPrivateStorageRelease(["source", "missing"], provider)).rejects.toThrow("database unavailable");
    expect(provider.recordInventory).toHaveBeenCalled();
    expect(provider.makePrivate).not.toHaveBeenCalled();
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("does not misclassify a listed object that fails signed verification as safely missing", async () => {
    const provider = fixture();
    provider.status.mockImplementation(async (url) => url.includes("/source?") ? 404 : url.includes("signature=") ? 200 : 403);
    await expect(runPrivateStorageRelease(["source", "missing"], provider)).rejects.toThrow("signed_access_failed");
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("still fails if a legacy unsigned URL remains public alongside missing references", async () => {
    const provider = fixture();
    provider.status.mockImplementation(async (url) => url === "https://utfs.io/f/source" || url.includes("signature=") ? 200 : 403);
    await expect(runPrivateStorageRelease(["source", "missing"], provider)).rejects.toThrow("legacy_unsigned_access_not_denied");
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("propagates provider ACL errors rather than reporting missing-object success", async () => {
    const provider = fixture();
    provider.makePrivate.mockRejectedValue(new Error("storage_rollout_acl_update_failed"));
    await expect(runPrivateStorageRelease(["source", "missing"], provider)).rejects.toThrow("acl_update_failed");
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
});
