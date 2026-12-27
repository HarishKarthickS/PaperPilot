import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadStudyMaterialFile, validateStudyMaterial } from "./source-upload";

class UploadRequest {
  static requests: UploadRequest[] = [];
  upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
  headers: Record<string, string> = {};
  withCredentials = false;
  status = 201;
  responseText = JSON.stringify({ sourceDocumentId: "source-1", extractionStatus: "queued" });
  onload?: () => void;
  onerror?: () => void;
  onloadend?: () => void;
  open = vi.fn();
  send = vi.fn();
  abort = vi.fn(() => this.onloadend?.());
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  constructor() { UploadRequest.requests.push(this); }
  complete() { this.onload?.(); this.onloadend?.(); }
}

const file = () => new File(["Lesson notes"], "Lesson notes.txt");

describe("private study material upload", () => {
  beforeEach(() => { UploadRequest.requests = []; vi.stubGlobal("XMLHttpRequest", UploadRequest); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("sends authenticated binary bytes with the filename, draft and progress", async () => {
    document.cookie = "veda_access=access-token";
    const source = file();
    const progress = vi.fn();
    const result = uploadStudyMaterialFile(source, "draft-1", new AbortController().signal, progress);
    const request = UploadRequest.requests[0]!;
    expect(request.open).toHaveBeenCalledWith("POST", expect.stringMatching(/\/api\/files\/upload$/));
    expect(request.withCredentials).toBe(true);
    expect(request.headers).toEqual({ "Content-Type": "text/plain", "X-File-Name": "Lesson%20notes.txt", "X-Source-Draft-Id": "draft-1", Authorization: "Bearer access-token" });
    expect(request.send).toHaveBeenCalledWith(source);
    request.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 } as ProgressEvent);
    expect(progress).toHaveBeenCalledWith(50);
    request.complete();
    await expect(result).resolves.toEqual({ sourceDocumentId: "source-1", extractionStatus: "queued" });
  });

  it("preserves the request id on a retry after an API error", async () => {
    const source = file();
    const first = uploadStudyMaterialFile(source, "stable-draft", new AbortController().signal, vi.fn());
    UploadRequest.requests[0]!.status = 503;
    UploadRequest.requests[0]!.responseText = JSON.stringify({ error: "Try again shortly." });
    UploadRequest.requests[0]!.complete();
    await expect(first).rejects.toThrow("Try again shortly.");
    const retry = uploadStudyMaterialFile(source, "stable-draft", new AbortController().signal, vi.fn());
    expect(UploadRequest.requests[1]!.headers["X-Source-Draft-Id"]).toBe("stable-draft");
    UploadRequest.requests[1]!.complete();
    await expect(retry).resolves.toMatchObject({ sourceDocumentId: "source-1" });
  });

  it("aborts the request and reports cancellation", async () => {
    const controller = new AbortController();
    const result = uploadStudyMaterialFile(file(), "draft", controller.signal, vi.fn());
    controller.abort(new Error("Upload cancelled."));
    await expect(result).rejects.toThrow("Upload cancelled.");
    expect(UploadRequest.requests[0]!.abort).toHaveBeenCalledOnce();
  });

  it("rejects unsupported, empty and oversized material before sending", () => {
    expect(() => validateStudyMaterial(new File(["test"], "notes.zip"))).toThrow(/Choose a readable/);
    expect(() => validateStudyMaterial(new File([], "notes.pdf"))).toThrow(/Choose a readable/);
    expect(() => validateStudyMaterial(new File([new Uint8Array(2 * 1024 * 1024 + 1)], "notes.txt"))).toThrow(/2 MB/);
    expect(validateStudyMaterial(new File(["pdf"], "notes.PDF", { type: "application/octet-stream" }))).toBe("application/pdf");
  });
});
