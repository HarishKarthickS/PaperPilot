import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseStoredFiles } from "./storage-release.js";

const fixture = vi.hoisted(() => ({
  events: [] as string[],
  insertOne: vi.fn(),
  sourceDistinct: vi.fn(),
  exportDistinct: vi.fn(),
  sourceUpdate: vi.fn(),
  exportUpdate: vi.fn(),
  listFiles: vi.fn(),
  updateACL: vi.fn(),
  deleteFiles: vi.fn(),
}));

vi.mock("mongoose", () => ({ default: { connection: { db: { collection: () => ({ insertOne: fixture.insertOne }) } } } }));
vi.mock("../config/env.js", () => ({ env: { UPLOADTHING_TOKEN: "test-uploadthing-config" } }));
vi.mock("../models/index.js", () => ({
  SourceDocument: { distinct: fixture.sourceDistinct, updateMany: fixture.sourceUpdate },
  PdfExport: { distinct: fixture.exportDistinct, updateMany: fixture.exportUpdate },
}));
vi.mock("uploadthing/server", () => ({
  UTFile: class {},
  UTApi: class {
    listFiles = fixture.listFiles;
    uploadFiles = async () => ({ data: { key: "probe" } });
    generateSignedURL = async (key: string) => ({ ufsUrl: `https://files.example/${key}?signature=test` });
    updateACL = fixture.updateACL;
    deleteFiles = fixture.deleteFiles;
  },
}));

describe("storage release database adapter", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fixture.events.length = 0;
    fixture.sourceDistinct.mockResolvedValue(["source-existing", "source-missing"]);
    fixture.exportDistinct.mockResolvedValue(["export-missing"]);
    fixture.listFiles.mockResolvedValue({ files: [{ key: "source-existing", status: "Uploaded" }, { key: "unrelated", status: "Uploaded" }], hasMore: false });
    fixture.insertOne.mockImplementation(async () => { fixture.events.push("inventory"); });
    fixture.sourceUpdate.mockImplementation(async () => { fixture.events.push("metadata"); });
    fixture.exportUpdate.mockImplementation(async () => { fixture.events.push("metadata"); });
    fixture.updateACL.mockImplementation(async () => { fixture.events.push("acl"); return { success: true }; });
    fixture.deleteFiles.mockResolvedValue({ success: true });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(null, { status: url.includes("signature=") ? 206 : 403 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("persists missing-reference inventory before metadata and ACL changes, retaining content and history", async () => {
    await expect(releaseStoredFiles()).resolves.toMatchObject({ referencedFiles: 3, missingFiles: 2, verifiedPrivateFiles: 1 });
    expect(fixture.insertOne).toHaveBeenCalledExactlyOnceWith({
      createdAt: expect.any(Date), scope: "PaperPilot referenced source and export objects",
      files: [
        { key: "source-missing", storageStatus: "missing", previousAccess: null },
        { key: "export-missing", storageStatus: "missing", previousAccess: null },
        { key: "source-existing", storageStatus: "available", previousAccess: "private" },
      ],
    });
    for (const update of [fixture.sourceUpdate, fixture.exportUpdate]) {
      expect(update).toHaveBeenCalledWith({ fileKey: { $in: ["source-missing", "export-missing"] } }, {
        $set: { storageStatus: "missing", storageCheckedAt: expect.any(Date) },
      });
      expect(update).toHaveBeenCalledTimes(2);
    }
    expect(fixture.events[0]).toBe("inventory");
    expect(fixture.events.at(-1)).toBe("acl");
    expect(fixture.updateACL).toHaveBeenCalledExactlyOnceWith(["source-existing"], "private");
    expect(fixture.deleteFiles).toHaveBeenCalledExactlyOnceWith("probe");
  });

  it("leaves records and ACLs unchanged if the private audit cannot be persisted", async () => {
    fixture.insertOne.mockRejectedValue(new Error("audit unavailable"));
    await expect(releaseStoredFiles()).rejects.toThrow("audit unavailable");
    expect(fixture.sourceUpdate).not.toHaveBeenCalled();
    expect(fixture.exportUpdate).not.toHaveBeenCalled();
    expect(fixture.updateACL).not.toHaveBeenCalled();
    expect(fixture.deleteFiles).toHaveBeenCalledExactlyOnceWith("probe");
  });

  it("never marks references missing from a partial provider listing", async () => {
    fixture.listFiles.mockResolvedValueOnce({ files: [{ key: "source-existing", status: "Uploaded" }], hasMore: true })
      .mockRejectedValueOnce(new Error("provider listing unavailable"));
    await expect(releaseStoredFiles()).rejects.toThrow("provider listing unavailable");
    expect(fixture.listFiles).toHaveBeenNthCalledWith(2, { limit: 500, offset: 1 });
    expect(fixture.insertOne).not.toHaveBeenCalled();
    expect(fixture.sourceUpdate).not.toHaveBeenCalled();
    expect(fixture.exportUpdate).not.toHaveBeenCalled();
    expect(fixture.updateACL).not.toHaveBeenCalled();
    expect(fixture.deleteFiles).not.toHaveBeenCalled();
  });

  it("blocks incomplete pagination before inventory or changes", async () => {
    fixture.listFiles.mockResolvedValue({ files: [], hasMore: true });
    await expect(releaseStoredFiles()).rejects.toThrow("listing_incomplete");
    expect(fixture.insertOne).not.toHaveBeenCalled();
    expect(fixture.sourceUpdate).not.toHaveBeenCalled();
    expect(fixture.exportUpdate).not.toHaveBeenCalled();
    expect(fixture.updateACL).not.toHaveBeenCalled();
  });
});
