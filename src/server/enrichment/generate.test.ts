import { describe, expect, it, mock } from "bun:test";
import { generateEnrichment, MAX_MARKDOWN_CHARS } from "./generate";

describe("enrichment generation", () => {
  it("bounds model input while calculating reading time from the full page", async () => {
    const calls: unknown[] = [];
    const run = mock(async (model: string, input: unknown) => { calls.push({ model, input }); return { response: { summary: "Summary", keyPoints: ["Point"], tags: ["TypeScript"] } }; });
    const markdown = "word ".repeat(3000);
    const result = await generateEnrichment(markdown, ["TypeScript"], { run });
    expect(result.readingMinutes).toBe(15);
    const input = (calls[0] as { input: unknown }).input as { messages: { content: string }[] };
    expect(input.messages[1].content.length).toBe(MAX_MARKDOWN_CHARS);
    expect(input.messages[0].content).toContain("TypeScript");
  });
  it("rejects malformed structured results", async () => {
    await expect(generateEnrichment("page", [], { run: async () => ({ response: { summary: "", keyPoints: [], tags: [] } }) })).rejects.toThrow();
  });
});
