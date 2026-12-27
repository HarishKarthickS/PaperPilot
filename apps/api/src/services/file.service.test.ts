import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfExport, SourceDocument } from "../models/index.js";
import { issuePdfAccess, issueSourceFileAccess } from "./file.service.js";

const { generateSignedURL } = vi.hoisted(() => ({ generateSignedURL: vi.fn() }));

vi.mock("uploadthing/server", () => ({
  UTApi: class {
    generateSignedURL = generateSignedURL;
  },
}));

vi.mock("../config/env.js", () => ({ env: { UPLOADTHING_TOKEN: "test-uploadthing-config" } }));

describe("protected file URLs", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    generateSignedURL.mockReset();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 206 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("signs a completed PDF for its workspace and assignment, preserving both URL fields", async () => {
    const find = vi.spyOn(PdfExport, "findOne").mockResolvedValue({ fileKey: "teacher-file" });
    const ufsUrl = "https://files.example/teacher.pdf?test-signature";
    generateSignedURL.mockResolvedValue({ ufsUrl });

    await expect(issuePdfAccess("export-1", "assignment-1", "workspace-1")).resolves.toEqual({ url: ufsUrl, ufsUrl });
    expect(find).toHaveBeenCalledWith({
      _id: "export-1",
      assignmentId: "assignment-1",
      workspaceId: "workspace-1",
      status: "completed",
    });
    expect(generateSignedURL).toHaveBeenCalledWith("teacher-file", { expiresIn: 300 });
  });

  it("does not sign a PDF missing from the requesting workspace or assignment", async () => {
    vi.spyOn(PdfExport, "findOne").mockResolvedValue(null);

    await expect(issuePdfAccess("export-1", "assignment-1", "other-workspace"))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(generateSignedURL).not.toHaveBeenCalled();
  });

  it("signs authorized source material and refuses a missing workspace match", async () => {
    const find = vi.spyOn(SourceDocument, "findOne").mockResolvedValueOnce({ fileKey: "source-file" }).mockResolvedValueOnce(null);
    const ufsUrl = "https://files.example/source.pdf?test-signature";
    generateSignedURL.mockResolvedValue({ ufsUrl });

    await expect(issueSourceFileAccess("file-1", "workspace-1")).resolves.toEqual({ url: ufsUrl, ufsUrl });
    expect(find).toHaveBeenCalledWith({ _id: "file-1", workspaceId: "workspace-1" });
    expect(generateSignedURL).toHaveBeenCalledWith("source-file", { expiresIn: 300 });
    await expect(issueSourceFileAccess("file-1", "other-workspace")).rejects.toMatchObject({ statusCode: 404 });
    expect(generateSignedURL).toHaveBeenCalledTimes(1);
  });
  it("returns 410 for known missing files without issuing fabricated signed URLs", async () => {
    vi.spyOn(PdfExport, "findOne").mockResolvedValue({ fileKey: "old-export", storageStatus: "missing" });
    vi.spyOn(SourceDocument, "findOne").mockResolvedValue({ fileKey: "old-source", storageStatus: "missing", extractedText: "Preserved text" });
    await expect(issuePdfAccess("export-1", "assignment-1", "workspace-1")).rejects.toMatchObject({ statusCode: 410 });
    await expect(issueSourceFileAccess("file-1", "workspace-1")).rejects.toMatchObject({ statusCode: 410 });
    expect(generateSignedURL).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("marks a newly missing source without changing extracted content and returns no download", async () => {
    vi.spyOn(SourceDocument, "findOne").mockResolvedValue({ _id: "file-1", fileKey: "source-file", extractedText: "Preserved text" });
    const update = vi.spyOn(SourceDocument, "updateOne").mockResolvedValue({} as never);
    generateSignedURL.mockResolvedValue({ ufsUrl: "https://files.example/source?signature=test" });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 404 }));
    await expect(issueSourceFileAccess("file-1", "workspace-1")).rejects.toMatchObject({ statusCode: 410 });
    expect(update).toHaveBeenCalledExactlyOnceWith({ _id: "file-1", fileKey: "source-file" }, {
      $set: { storageStatus: "missing", storageCheckedAt: expect.any(Date) },
    });
  });
  it("keeps export history and marks an object removed after rollout", async () => {
    vi.spyOn(PdfExport, "findOne").mockResolvedValue({ _id: "export-1", fileKey: "export-file" });
    const update = vi.spyOn(PdfExport, "updateOne").mockResolvedValue({} as never);
    generateSignedURL.mockResolvedValue({ ufsUrl: "https://files.example/export?signature=test" });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 410 }));
    await expect(issuePdfAccess("export-1", "assignment-1", "workspace-1")).rejects.toMatchObject({ statusCode: 410 });
    expect(update).toHaveBeenCalledExactlyOnceWith({ _id: "export-1", fileKey: "export-file" }, {
      $set: { storageStatus: "missing", storageCheckedAt: expect.any(Date) },
    });
  });
  it.each([401, 403, 429, 500])("does not classify signed access failure %s as a missing object", async (status) => {
    vi.spyOn(PdfExport, "findOne").mockResolvedValue({ fileKey: "export-file" });
    const update = vi.spyOn(PdfExport, "updateOne");
    generateSignedURL.mockResolvedValue({ ufsUrl: "https://files.example/export?signature=test" });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status }));
    await expect(issuePdfAccess("export-1", "assignment-1", "workspace-1")).rejects.toMatchObject({ statusCode: 503 });
    expect(update).not.toHaveBeenCalled();
  });
  it("returns a retryable failure for network/provider errors without exposing provider details", async () => {
    vi.spyOn(PdfExport, "findOne").mockResolvedValue({ fileKey: "export-file" });
    generateSignedURL.mockRejectedValue(new Error("provider-sensitive-detail"));
    await expect(issuePdfAccess("export-1", "assignment-1", "workspace-1")).rejects.toMatchObject({ statusCode: 503, message: "File storage access could not be verified. Try again shortly." });
  });
});
