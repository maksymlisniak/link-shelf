import { describe, expect, it } from "bun:test";
import { classifyEnrichmentError } from "./errors";

describe("Workers AI failure classification", () => {
  it("distinguishes quota, capacity and configuration errors", () => {
    expect(
      classifyEnrichmentError(new Error("3036: daily limit"), "ai"),
    ).toMatchObject({ kind: "daily_quota", code: "3036" });
    expect(
      classifyEnrichmentError(new Error("3040: capacity"), "ai"),
    ).toMatchObject({ kind: "temporary", code: "3040" });
    expect(
      classifyEnrichmentError(new Error("3042: invalid model"), "ai"),
    ).toMatchObject({ kind: "permanent", code: "3042" });
    expect(
      classifyEnrichmentError(new Error("missing"), "configuration").kind,
    ).toBe("permanent");
    expect(classifyEnrichmentError(new Error("unknown secret"), "ai")).toEqual({
      kind: "temporary",
      reason: "processing_error",
    });
  });
});
