import { describe, expect, it, vi } from "vitest";
import { runPrivateStorageRelease, type StorageReleaseProvider } from "./storage-release.service.js";

function fixture() {
  return {
    uploadedKeys: vi.fn(async () => new Set(["source", "export", "unrelated"])),
    createPrivateProbe: vi.fn(async () => ({ key: "probe", signedUrl: "https://app.ufs.sh/f/probe?signature=fixture" })),
    makePrivate: vi.fn(async (_keys: string[]) => {}),
    signedUrl: vi.fn(async (key: string) => `https://app.ufs.sh/f/${key}?signature=fixture`),
    recordInventory: vi.fn(async (_files: { key: string; previousAccess: "public" | "private" }[]) => {}),
    status: vi.fn(async (url: string) => url.includes("signature=") ? 200 : 403),
    removeProbe: vi.fn(async (_key: string) => {}),
  } satisfies StorageReleaseProvider;
}

describe("private storage rollout", () => {
  it("migrates unique referenced files, verifies access, and leaves unrelated objects alone", async () => {
    const provider = fixture();
    await expect(runPrivateStorageRelease(["source", "source", "export"], provider)).resolves.toMatchObject({ verifiedPrivateFiles: 2 });
    expect(provider.makePrivate).toHaveBeenCalledWith(["source", "export"]);
    expect(provider.recordInventory).toHaveBeenCalledWith([{ key: "source", previousAccess: "private" }, { key: "export", previousAccess: "private" }]);
    expect(provider.recordInventory.mock.invocationCallOrder[0]).toBeLessThan(provider.makePrivate.mock.invocationCallOrder[0]);
    expect(provider.status).toHaveBeenCalledWith("https://utfs.io/f/source");
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
  it("stops before changing files when a referenced object is missing", async () => {
    const provider = fixture();
    await expect(runPrivateStorageRelease(["missing"], provider)).rejects.toThrow("referenced_objects_missing");
    expect(provider.createPrivateProbe).not.toHaveBeenCalled();
    expect(provider.makePrivate).not.toHaveBeenCalled();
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
    expect(provider.removeProbe).toHaveBeenCalledWith("probe");
  });
});
