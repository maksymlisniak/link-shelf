import { afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { useTestDom } from "../../../test/dom";
import type { LinkCard } from "./LinkCarousel";

const dom = useTestDom();
let LinkShelf: typeof import("./LinkShelf").default;
let originalFetch: typeof fetch;

const card = (id: number): LinkCard => ({
  id, url: `https://example.com/${id}`, title: `Link ${id}`,
  host: "example.com", description: "Description", image: null,
});
let links: LinkCard[];
let failList: boolean;
let failDelete: boolean;
let failSave: boolean;
let requests: { url: string; method: string; body?: string }[];

beforeAll(async () => {
  LinkShelf = (await import("./LinkShelf")).default;
  originalFetch = globalThis.fetch;
});

beforeEach(() => {
  links = [];
  failList = false;
  failDelete = false;
  failSave = false;
  requests = [];
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method || "GET";
    requests.push({ url, method, body: init?.body as string | undefined });
    if (method === "POST") {
      if (failSave) return Response.json({ error: "Save failed" }, { status: 502 });
      const body = JSON.parse(String(init?.body)) as { url: string };
      links.unshift({ ...card(42), url: body.url, title: "New link" });
      return Response.json(links[0], { status: 201 });
    }
    if (method === "DELETE") {
      if (failDelete) return Response.json({ error: "Delete failed" }, { status: 500 });
      const id = Number(url.split("/").at(-1));
      links = links.filter((item) => item.id !== id);
      return new Response(null, { status: 204 });
    }
    if (failList) return Response.json({ error: "Could not load" }, { status: 500 });
    const page = Number(new URL(url, "http://localhost").searchParams.get("page"));
    return Response.json({ items: links.slice((page - 1) * 20, page * 20), hasMore: links.length > page * 20 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("LinkShelf", () => {
  it("shows an empty shelf and retries a failed list request", async () => {
    failList = true;
    const ui = dom.render(<LinkShelf />);
    const user = dom.userEvent.setup({ document: dom.document });
    expect((await ui.findByRole("alert")).textContent).toContain("Could not load");
    failList = false;
    await user.click(ui.getByRole("button", { name: "Retry" }));
    expect(await ui.findByText("No links saved yet.")).toBeTruthy();
  });

  it("opens the form, saves a link, and refreshes the list", async () => {
    const ui = dom.render(<LinkShelf />);
    const user = dom.userEvent.setup({ document: dom.document });
    await ui.findByText("No links saved yet.");
    await user.click(ui.getByRole("button", { name: "Save a new link" }));
    const dialog = ui.getByRole("dialog", { name: "Save a new link" });
    await user.type(dom.within(dialog).getByLabelText("Link URL"), "https://example.com/new");
    await user.click(dom.within(dialog).getByRole("button", { name: "Save link" }));
    expect(await ui.findByRole("link", { name: "New link" })).toBeTruthy();
    expect(requests.find((request) => request.method === "POST")?.body).toBe(JSON.stringify({ url: "https://example.com/new" }));
  });

  it("keeps the form open when saving fails", async () => {
    failSave = true;
    const ui = dom.render(<LinkShelf />);
    const user = dom.userEvent.setup({ document: dom.document });
    await ui.findByText("No links saved yet.");
    await user.click(ui.getByRole("button", { name: "Save a new link" }));
    const dialog = ui.getByRole("dialog", { name: "Save a new link" });
    await user.type(dom.within(dialog).getByLabelText("Link URL"), "https://example.com/new");
    await user.click(dom.within(dialog).getByRole("button", { name: "Save link" }));
    expect(await dom.within(dialog).findByText("Save failed")).toBeTruthy();
    expect(ui.getByRole("dialog", { name: "Save a new link" })).toBeTruthy();
  });

  it("supports cancellation, reports deletion errors, and deletes after confirmation", async () => {
    links = [card(1)];
    const ui = dom.render(<LinkShelf />);
    const user = dom.userEvent.setup({ document: dom.document });
    await user.click(await ui.findByRole("button", { name: "Delete Link 1" }));
    let dialog = ui.getByRole("dialog", { name: "Delete link?" });
    await user.click(dom.within(dialog).getByRole("button", { name: "Cancel" }));
    expect(requests.filter((request) => request.method === "DELETE")).toHaveLength(0);
    await user.click(ui.getByRole("button", { name: "Delete Link 1" }));
    dialog = ui.getByRole("dialog", { name: "Delete link?" });
    failDelete = true;
    await user.click(dom.within(dialog).getByRole("button", { name: "Delete" }));
    expect(await dom.within(dialog).findByText("Delete failed")).toBeTruthy();
    failDelete = false;
    await user.click(dom.within(dialog).getByRole("button", { name: "Delete" }));
    expect(await ui.findByText("No links saved yet.")).toBeTruthy();
  });

  it("returns to the previous page after deleting the last card", async () => {
    links = Array.from({ length: 21 }, (_, index) => card(index + 1));
    const ui = dom.render(<LinkShelf />);
    const user = dom.userEvent.setup({ document: dom.document });
    await user.click(await ui.findByRole("button", { name: "Next" }));
    await user.click(await ui.findByRole("button", { name: "Delete Link 21" }));
    const dialog = ui.getByRole("dialog", { name: "Delete link?" });
    await user.click(dom.within(dialog).getByRole("button", { name: "Delete" }));
    expect(await ui.findByRole("link", { name: "Link 1" })).toBeTruthy();
    expect(requests.some((request) => request.url.includes("page=2"))).toBe(true);
  });
});
