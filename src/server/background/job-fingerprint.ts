// A job token is a random scrape/content key. Persist only its fingerprint, never the token or owner ID.
export async function jobFingerprint(
  task: "scrape" | "enrichment",
  linkId: unknown,
  userId: unknown,
  key: unknown,
): Promise<string | null> {
  if (
    typeof linkId !== "number" ||
    !Number.isSafeInteger(linkId) ||
    linkId <= 0 ||
    typeof userId !== "string" ||
    !userId ||
    userId.length > 512 ||
    typeof key !== "string" ||
    !key ||
    key.length > 4096
  )
    return null;
  const input = JSON.stringify([task, linkId, userId, key]);
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
