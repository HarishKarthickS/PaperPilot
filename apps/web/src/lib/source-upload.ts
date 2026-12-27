import { apiUrl } from "./api";
import { getCookie } from "./cookies";

const contentTypes: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function validateStudyMaterial(file: File) {
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  if (!contentTypes[extension] || file.size === 0 || file.size > (extension === "txt" ? 2 : 10) * 1024 * 1024) {
    throw new Error("Choose a readable PDF or DOCX up to 10 MB, or a TXT file up to 2 MB.");
  }
  return contentTypes[extension];
}

export type SourceUploadResult = { sourceDocumentId: string; extractionStatus: string };

export function uploadStudyMaterialFile(file: File, sourceDraftId: string, signal: AbortSignal, onProgress: (progress: number) => void): Promise<SourceUploadResult> {
  const contentType = validateStudyMaterial(file);
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const aborted = () => {
      request.abort();
      reject(signal.reason instanceof Error ? signal.reason : new Error("Upload cancelled. Retry or remove the material to continue."));
    };
    if (signal.aborted) { aborted(); return; }
    request.open("POST", `${apiUrl}/api/files/upload`);
    request.withCredentials = true;
    request.setRequestHeader("Content-Type", contentType);
    request.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    request.setRequestHeader("X-Source-Draft-Id", sourceDraftId);
    const token = getCookie("veda_access");
    if (token) request.setRequestHeader("Authorization", `Bearer ${token}`);
    signal.addEventListener("abort", aborted, { once: true });
    request.onloadend = () => signal.removeEventListener("abort", aborted);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100));
    };
    request.onerror = () => reject(new Error("Study material could not be uploaded. Check your connection and retry."));
    request.onload = () => {
      let data: Partial<SourceUploadResult> & { error?: string };
      try { data = JSON.parse(request.responseText); } catch { data = {}; }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(data.error || "Study material could not be uploaded. Please retry."));
      } else if (!data.sourceDocumentId || !data.extractionStatus) {
        reject(new Error("The upload could not be confirmed. Please retry."));
      } else {
        resolve(data as SourceUploadResult);
      }
    };
    request.send(file);
  });
}
