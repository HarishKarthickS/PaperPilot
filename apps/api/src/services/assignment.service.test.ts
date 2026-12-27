import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../queues/index.js", () => ({
  generationQueue: { add: vi.fn() },
  extractionQueue: { add: vi.fn() },
  pdfQueue: { add: vi.fn() },
}));

import { AssessmentRevision, Assignment, GenerationRun, SourceDocument } from "../models/index.js";
import { generationQueue } from "../queues/index.js";
import { getAssignment, listAssignments, startGenerationRun } from "./assignment.service.js";

describe("assignment service", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("looks up generated papers by title, subject, or grade and returns the requested page", async () => {
    const actor = { userId: "user-1", workspaceId: "workspace-1", role: "TEACHER" };
    const page = {
      sort: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([{ _id: "assignment-13" }]),
    };
    const find = vi.spyOn(Assignment, "find").mockReturnValue(page as never);
    vi.spyOn(Assignment, "countDocuments").mockResolvedValue(13);

    await expect(listAssignments(actor, { search: "Grade 8 (A)", page: "2", generated: "true" }))
      .resolves.toEqual({ items: [{ _id: "assignment-13" }], page: 2, total: 13, pages: 2 });

    const match = { $regex: "Grade 8 \\(A\\)", $options: "i" };
    expect(find).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      archivedAt: null,
      currentRevisionId: { $ne: null },
      $or: [{ name: match }, { subject: match }, { grade: match }],
    });
    expect(page.skip).toHaveBeenCalledWith(12);
    expect(page.limit).toHaveBeenCalledWith(12);
  });

  it("includes the latest generation run summary with assignment details", async () => {
    vi.spyOn(Assignment, "findOne").mockResolvedValue({
      _id: "assignment-1",
      workspaceId: "workspace-1",
      currentRevisionId: "revision-1",
    } as any);
    vi.spyOn(AssessmentRevision, "findById").mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: "revision-1", version: 1, sections: [] }),
    } as any);
    vi.spyOn(GenerationRun, "findOne").mockReturnValue({
      sort: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        _id: { toString: () => "run-1" },
        status: "failed",
        progress: 100,
        message: "Generation failed after multiple attempts.",
        error: "Generation failed after multiple attempts.",
        action: "initial",
        updatedAt: new Date("2026-05-27T10:00:00.000Z"),
      }),
    } as any);

    const detail = await getAssignment("assignment-1", {
      userId: "user-1",
      workspaceId: "workspace-1",
      role: "TEACHER",
    });

    expect(detail.latestRun).toMatchObject({
      runId: "run-1",
      status: "failed",
      progress: 100,
      action: "initial",
    });
  });

  it("keeps completed extracted text usable when the original file is unavailable", async () => {
    const actor = { userId: "user-1", workspaceId: "workspace-1", role: "TEACHER" };
    vi.spyOn(Assignment, "findOne").mockResolvedValue({ _id: "assignment-1", sourceDocumentId: "source-1" });
    vi.spyOn(SourceDocument, "findOne").mockResolvedValue({ storageStatus: "missing", extractionStatus: "completed", extractedText: "Saved study material" });
    vi.spyOn(GenerationRun, "create").mockResolvedValue({ id: "run-1" } as never);
    vi.spyOn(Assignment, "findByIdAndUpdate").mockResolvedValue({} as never);
    await expect(startGenerationRun("assignment-1", actor)).resolves.toEqual({ id: "run-1" });
    expect(generationQueue.add).toHaveBeenCalledWith("initial", expect.objectContaining({ runId: "run-1" }), expect.any(Object));
  });

  it("explains unavailable unextracted source material without starting generation", async () => {
    const actor = { userId: "user-1", workspaceId: "workspace-1", role: "TEACHER" };
    vi.spyOn(Assignment, "findOne").mockResolvedValue({ _id: "assignment-1", sourceDocumentId: "source-1" });
    vi.spyOn(SourceDocument, "findOne").mockResolvedValue({ storageStatus: "missing", extractionStatus: "queued" });
    const create = vi.spyOn(GenerationRun, "create");
    await expect(startGenerationRun("assignment-1", actor)).rejects.toMatchObject({ statusCode: 410 });
    expect(create).not.toHaveBeenCalled();
  });
});
