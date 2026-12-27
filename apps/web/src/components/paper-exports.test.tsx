import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiRequest } from "@/lib/api";
import { PaperExports } from "./paper-exports";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api")>(), apiRequest: vi.fn(),
}));

const completed = { _id: "export-1", revisionId: "revision-1", variant: "student", template: "modern", status: "completed" };

function showExports() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PaperExports assignmentId="assignment-1" revisionId="revision-1" /></QueryClientProvider>);
}

describe("PDF storage availability", () => {
  beforeEach(() => { vi.mocked(apiRequest).mockReset(); });

  it("shows unavailable exports honestly and lets a teacher prepare a new PDF", async () => {
    vi.mocked(apiRequest).mockImplementation(async (_path, options) => options?.method === "POST"
      ? { ...completed, _id: "export-2", status: "queued" }
      : [{ ...completed, storageStatus: "missing" }] as never);
    showExports();
    const prepare = await screen.findByRole("button", { name: "Prepare new PDF" });
    expect(screen.getByText(/This PDF is unavailable in file storage/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open PDF" })).not.toBeInTheDocument();
    expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.endsWith("/access"))).toBe(false);
    fireEvent.click(prepare);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("/assignments/assignment-1/exports", {
      method: "POST", body: JSON.stringify({ variant: "student", template: "modern" }),
    }));
    expect(await screen.findByRole("button", { name: "Preparing PDF…" })).toBeDisabled();
  });

  it("offers a new export when an object disappears after the list was loaded", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.endsWith("/access")) throw new ApiError("PDF unavailable", 410);
      return [completed] as never;
    });
    showExports();
    expect(await screen.findByRole("button", { name: "Prepare new PDF" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Refresh PDF link" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open PDF" })).not.toBeInTheDocument();
    expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.endsWith("/access"))).toHaveLength(1);
  });

  it("keeps provider failures retryable without calling them deleted files", async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.endsWith("/access")) throw new ApiError("Storage temporarily unavailable", 503);
      return [completed] as never;
    });
    showExports();
    expect(await screen.findByRole("button", { name: "Refresh PDF link" }, { timeout: 5000 })).toBeEnabled();
    expect(screen.queryByText(/This PDF is unavailable in file storage/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open PDF" })).not.toBeInTheDocument();
  });
});
