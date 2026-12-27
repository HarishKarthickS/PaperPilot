import { genUploader } from "uploadthing/client";
import type { UploadRouter } from "@veda/api/uploadthing-types";
import { apiUrl } from "./api";
import { getCookie } from "./cookies";

export const { uploadFiles, routeRegistry } = genUploader<UploadRouter>({
  url: `${apiUrl}/api/uploadthing`,
  fetch: (input, init) => {
    const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const endpoint = new URL(`${apiUrl}/api/uploadthing`);
    const destination = new URL(requestUrl, endpoint);
    const isApiRequest = destination.origin === endpoint.origin && (
      destination.pathname === endpoint.pathname || destination.pathname.startsWith(`${endpoint.pathname}/`)
    );
    if (!isApiRequest) return fetch(input, init);

    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
    const token = getCookie("veda_access");
    if (token) headers.set("Authorization", `Bearer ${token}`);

    return fetch(input, { ...init, headers, credentials: "include" });
  },
});
