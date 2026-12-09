import { describe, expect, it, mock } from "bun:test";
import { generateEnrichment, MAX_MARKDOWN_CHARS } from "./generate";

describe("enrichment generation", () => {
  it("bounds model input while calculating reading time from the full page", async () => {
    const calls: unknown[] = [];
    const run = mock(async (model: string, input: unknown) => {
      calls.push({ model, input });
      return {
        response: {
          summary: "Summary",
          keyPoints: ["Point"],
          tags: ["TypeScript"],
        },
      };
    });
    const markdown = "word ".repeat(3000);
    const result = await generateEnrichment(markdown, ["TypeScript"], { run });
    expect(result.readingMinutes).toBe(15);
    const input = (calls[0] as { input: unknown }).input as {
      messages: { content: string }[];
    };
    expect(input.messages[1].content.length).toBe(MAX_MARKDOWN_CHARS);
    expect(input.messages[0].content).not.toContain("TypeScript");
  });
  it("keeps useful results when the model returns too many tags or points", async () => {
    const result = await generateEnrichment("A news article", ["javascript"], {
      run: async () => ({
        response: {
          summary: "News",
          keyPoints: Array.from({ length: 7 }, (_, index) => `Point ${index}`),
          tags: ["Cuba", "elections", "news", "Havana", "aviation", "politics"],
        },
      }),
    });
    expect(result.tags).toEqual([
      "Cuba",
      "elections",
      "news",
      "Havana",
      "aviation",
    ]);
    expect(result.keyPoints).toHaveLength(5);
  });
  it("accepts fenced JSON without attempting to repair truncated output", async () => {
    const result = await generateEnrichment("page", [], {
      run: async () => ({
        response: '```json\n{"summary":"Useful","keyPoints":[],"tags":[]}\n```',
      }),
    });
    expect(result.summary).toBe("Useful");
    await expect(
      generateEnrichment("page", [], {
        run: async () => ({ response: '{"summary":"cut off' }),
      }),
    ).rejects.toThrow();
  });
  it("rejects malformed structured results", async () => {
    await expect(
      generateEnrichment("page", [], {
        run: async () => ({
          response: { summary: "", keyPoints: [], tags: [] },
        }),
      }),
    ).rejects.toThrow();
  });
  it("keeps a valid summary when optional lists are missing or contain unusable entries", async () => {
    const result = await generateEnrichment("A page", [], {
      run: async () => ({
        response: {
          summary: "Summary",
          tags: ["  News  ", null, "", "x".repeat(41), "news"],
          keyPoints: null,
        },
      }),
    });
    expect(result.summary).toBe("Summary");
    expect(result.keyPoints).toEqual([]);
    expect(result.tags).toEqual(["News"]);
  });
});
