import { beforeEach, describe, expect, it, vi } from "vitest";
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
  });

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
});
