import { deleteCookie, getCookie, setCookie } from "./cookies";

export const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
let refreshInFlight: Promise<unknown> | undefined;

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiRequest<T>(path: string, options?: RequestInit, canRefresh = true): Promise<T> {
  const token = getCookie("veda_access");
  const response = await fetch(`${apiUrl}/api${path}`, {
    ...options,
    credentials: "include",
    headers: {
      ...(options?.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options?.headers,
    },
  });

  if (response.status === 401 && canRefresh && !path.startsWith("/auth/") && !path.startsWith("/invites/")) {
    try {
      refreshInFlight ??= apiRequest("/auth/refresh", { method: "POST" }, false).finally(() => {
        refreshInFlight = undefined;
      });
      await refreshInFlight;
      return apiRequest<T>(path, options, false);
    } catch {
      // Ignore refresh errors, allow the original 401 flow to continue
    }
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error || "Something went wrong. Please try again.", response.status);
  }
  if (response.status === 204) {
    if (path === "/auth/logout") {
      deleteCookie("veda_access");
      deleteCookie("veda_refresh");
    }
    return undefined as T;
  }
  
  const data = await response.json();
  if (data && typeof data === "object" && "tokens" in data) {
    const tokens = data.tokens as { accessToken?: string; refreshToken?: string } | undefined;
    if (tokens?.accessToken) setCookie("veda_access", tokens.accessToken, 7);
    if (tokens?.refreshToken) setCookie("veda_refresh", tokens.refreshToken, 30);
  }
  return data as T;
}

export type Session = {
  user: { _id: string; name: string; email: string; avatar?: string };
  workspace: { _id: string; name: string; city: string };
  role: "ADMIN" | "TEACHER";
};
