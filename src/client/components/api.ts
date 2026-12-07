export async function apiRequest(
  getToken: () => Promise<string | null>,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const token = await getToken();
  if (!token) throw new Error("Please sign in again.");
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error || `Request failed (${response.status})`);
  }
  return response;
}
