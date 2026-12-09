import { ZodError } from "zod";
import { InvalidModelJsonError } from "./generate";

export class AiTimeoutError extends Error {}
export class ContentTooLargeError extends Error {}

type Classification = {
  reason: string;
  kind: "temporary" | "permanent" | "daily_quota";
  code?: string;
};
const permanentCodes = new Set([
  "5007",
  "5004",
  "3039",
  "3003",
  "5018",
  "5016",
  "3023",
  "3041",
  "5035",
  "5019",
  "5005",
  "3042",
  "5028",
  "3006",
]);

export function classifyEnrichmentError(
  error: unknown,
  phase: string,
): Classification {
  if (error instanceof ContentTooLargeError)
    return { reason: "content_too_large", kind: "permanent" };
  if (phase === "configuration")
    return { reason: "configuration_error", kind: "permanent" };
  if (error instanceof AiTimeoutError)
    return { reason: "timeout", kind: "temporary" };
  if (error instanceof ZodError)
    return { reason: "invalid_response", kind: "temporary" };
  if (error instanceof InvalidModelJsonError)
    return { reason: "invalid_json", kind: "temporary" };
  if (phase === "ai" && error && typeof error === "object") {
    const value = error as { code?: unknown; message?: unknown };
    const raw =
      typeof value.code === "number" || typeof value.code === "string"
        ? String(value.code)
        : undefined;
    const match =
      typeof value.message === "string"
        ? value.message.match(/^(\d{4})(?=:)/)?.[1]
        : undefined;
    const code = raw && /^\d{4}$/.test(raw) ? raw : match;
    if (code === "3036")
      return { reason: "provider_quota", kind: "daily_quota", code };
    if (code && permanentCodes.has(code))
      return { reason: "provider_error", kind: "permanent", code };
    if (code) return { reason: "provider_error", kind: "temporary", code };
  }
  return { reason: "processing_error", kind: "temporary" };
}
