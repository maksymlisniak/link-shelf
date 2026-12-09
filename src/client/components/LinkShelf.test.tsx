import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from "bun:test";
import { useTestDom } from "../../../test/dom";
import { act } from "react";
import type { LinkCard } from "./LinkCarousel";

const dom = useTestDom();
let LinkShelf: typeof import("./LinkShelf").default;
let originalFetch: typeof fetch;

const getToken = async () => "test-session-token";

const card = (id: number): LinkCard => ({
  id,
  url: `https://example.com/${id}`,
  title: `Link ${id}`,
  host: "example.com",
  description: "Description",
  image: null,
  createdAt: new Date().toISOString(),
});
let links: LinkCard[];
let failList: boolean;
let failDelete: boolean;
let failSave: boolean;
let requests: {
  url: string;
  method: string;
  body?: string;
  authorization: string | null;
}[];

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
  globalThis.fetch = mock(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || "GET";
      requests.push({
        url,
        method,
        body: init?.body as string | undefined,
        authorization: new Headers(init?.headers).get("Authorization"),
      });
      if (method === "POST") {
        if (failSave)
          return Response.json({ error: "Save failed" }, { status: 502 });
        const body = JSON.parse(String(init?.body)) as { url: string };
        links.unshift({ ...card(42), url: body.url, title: "New link" });
        return Response.json(links[0], { status: 201 });
      }
      if (method === "DELETE") {
        if (failDelete)
          return Response.json({ error: "Delete failed" }, { status: 500 });
        const id = Number(url.split("/").at(-1));
        links = links.filter((item) => item.id !== id);
        return new Response(null, { status: 204 });
      }
      if (failList)
        return Response.json({ error: "Could not load" }, { status: 500 });
      const params = new URL(url, "http://localhost").searchParams;
      const page = Number(params.get("page"));
      const query = (params.get("q") ?? "").toLowerCase();
      const filtered = links.filter((item) =>
        [item.title, item.host, item.description ?? ""].some((value) =>
          value.toLowerCase().includes(query),
        ),
      );
      return Response.json({
        items: filtered.slice((page - 1) * 20, page * 20),
        hasMore: filtered.length > page * 20,
      });
    },
  ) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("LinkShelf", () => {
  it("shows compact AI insights and opens the full summary", async () => {
    links = [
      {
        ...card(1),
        aiSummary: "A useful summary",
        aiKeyPoints: ["First point"],
        readingMinutes: 3,
        tags: ["one", "two", "three"],
      },
    ];
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    expect((await ui.findAllByText("A useful summary")).length).toBeGreaterThan(
      0,
    );
    expect(ui.getByText("one · two · +1")).toBeTruthy();
    await user.click(
      ui.getByRole("button", { name: "View AI summary for Link 1" }),
    );
    const dialog = ui.getByRole("dialog", { name: "Link 1" });
    expect(dom.within(dialog).getByText("First point")).toBeTruthy();
    expect(dom.within(dialog).getByText("three")).toBeTruthy();
    const original = dom
      .within(dialog)
      .getByRole("link", { name: "Open original page" });
    expect(original.getAttribute("href")).toBe("https://example.com/1");
    expect(original.getAttribute("target")).toBe("_blank");
    expect(original.getAttribute("rel")).toContain("noopener");
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Close summary" }),
    );
    expect(ui.queryByRole("dialog", { name: "Link 1" })).toBeNull();
  });
  it("does not cancel a slow poll while a scrape is pending", async () => {
    links = [{ ...card(1), scrapeStatus: "pending" }];
    const previousFetch = globalThis.fetch;
    let listCalls = 0;
    let started!: () => void;
    const pollStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finish!: (response: Response) => void;
    let pollSignal: AbortSignal | undefined;
    const response = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    globalThis.fetch = mock(
      (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).startsWith("/api/links?") && ++listCalls === 2) {
          pollSignal = init?.signal ?? undefined;
          started();
          return response;
        }
        return previousFetch(input, init);
      },
    ) as unknown as typeof fetch;
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    await ui.findByText("Preparing page content…");
    await act(async () => {
      await Bun.sleep(5100);
    });
    await pollStarted;
    await act(async () => {
      await Bun.sleep(5200);
    });
    expect(pollSignal?.aborted).toBe(false);
    expect(listCalls).toBe(2);
    await act(async () => {
      finish(
        Response.json({
          items: [
            { ...card(1), title: "Ready link", scrapeStatus: "complete" },
          ],
          hasMore: false,
        }),
      );
    });
    await ui.findByText("Ready link");
    expect(ui.queryByText("Preparing page content…")).toBeNull();
  }, 16000);

  it("ignores an older search response after a newer search completes", async () => {
    links = [card(1)];
    const previousFetch = globalThis.fetch;
    let finish!: (response: Response) => void;
    let signal: AbortSignal | undefined;
    const oldResponse = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    globalThis.fetch = mock(
      (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("q=old")) {
          signal = init?.signal ?? undefined;
          return oldResponse;
        }
        if (String(input).includes("q=new"))
          return Promise.resolve(
            Response.json({
              items: [{ ...card(2), title: "New result" }],
              hasMore: false,
            }),
          );
        return previousFetch(input, init);
      },
    ) as unknown as typeof fetch;
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    await ui.findByText("Link 1");
    const search = ui.getByRole("searchbox", { name: "Search saved links" });
    dom.fireEvent.change(search, { target: { value: "old" } });
    await dom.waitFor(() => expect(signal).toBeDefined());
    dom.fireEvent.change(search, { target: { value: "new" } });
    await ui.findByText("New result");
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      finish(
        Response.json({
          items: [{ ...card(3), title: "Stale result" }],
          hasMore: false,
        }),
      );
    });
    expect(ui.queryByText("Stale result")).toBeNull();
    expect(ui.getByText("New result")).toBeTruthy();
  });

  it("discards a pending page response when search resets the page", async () => {
    links = Array.from({ length: 21 }, (_, index) => card(index + 1));
    const previousFetch = globalThis.fetch;
    let finish!: (response: Response) => void;
    let signal: AbortSignal | undefined;
    const oldResponse = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    globalThis.fetch = mock(
      (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("page=2") && !String(input).includes("q=")) {
          signal = init?.signal ?? undefined;
          return oldResponse;
        }
        return previousFetch(input, init);
      },
    ) as unknown as typeof fetch;
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    await user.click(await ui.findByRole("button", { name: "Next" }));
    await dom.waitFor(() => expect(signal).toBeDefined());
    dom.fireEvent.change(
      ui.getByRole("searchbox", { name: "Search saved links" }),
      { target: { value: "Link 1" } },
    );
    await dom.waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.url.includes("page=1") && request.url.includes("q=Link+1"),
        ),
      ).toBe(true),
    );
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      finish(
        Response.json({
          items: [{ ...card(21), title: "Stale page" }],
          hasMore: false,
        }),
      );
    });
    expect(ui.queryByText("Stale page")).toBeNull();
    expect(await ui.findByRole("link", { name: "Link 1" })).toBeTruthy();
  });

  it("ignores an in-flight list response after saving a link", async () => {
    links = [card(1)];
    const previousFetch = globalThis.fetch;
    let finish!: (response: Response) => void;
    let signal: AbortSignal | undefined;
    let delayed = false;
    const oldResponse = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    globalThis.fetch = mock(
      (input: string | URL | Request, init?: RequestInit) => {
        if (!delayed && String(input).includes("q=New")) {
          delayed = true;
          signal = init?.signal ?? undefined;
          return oldResponse;
        }
        return previousFetch(input, init);
      },
    ) as unknown as typeof fetch;
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    await ui.findByText("Link 1");
    dom.fireEvent.change(
      ui.getByRole("searchbox", { name: "Search saved links" }),
      { target: { value: "New" } },
    );
    await dom.waitFor(() => expect(signal).toBeDefined());
    await user.click(ui.getByRole("button", { name: "Save a new link" }));
    const dialog = ui.getByRole("dialog", { name: "Save a new link" });
    await user.type(
      dom.within(dialog).getByLabelText("Link URL"),
      "https://example.com/new",
    );
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Save link" }),
    );
    await ui.findByRole("link", { name: "New link" });
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      finish(Response.json({ items: [], hasMore: false }));
    });
    expect(ui.getByRole("link", { name: "New link" })).toBeTruthy();
  });

  it("keeps existing cards mounted while search results load", async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const previousFetch = globalThis.fetch;
    links = [card(1)];
    globalThis.fetch = mock(
      (input: string | URL | Request, init?: RequestInit) =>
        String(input).includes("q=Link") ? pending : previousFetch(input, init),
    ) as unknown as typeof fetch;
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const original = await ui.findByRole("link", { name: "Link 1" });
    await dom.userEvent
      .setup({ document: dom.document })
      .type(ui.getByRole("searchbox", { name: "Search saved links" }), "Link");
    expect(await ui.findByText("Updating links…")).toBeTruthy();
    expect(ui.getByRole("link", { name: "Link 1" })).toBe(original);
    finish(Response.json({ items: [card(1)], hasMore: false }));
    await ui.findByRole("link", { name: "Link 1" });
    expect(ui.getByRole("link", { name: "Link 1" })).toBe(original);
  });
  it("searches saved links and shows when no matches are found", async () => {
    links = [card(1), card(2)];
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    await ui.findByText("Link 1");
    await user.type(
      ui.getByRole("searchbox", { name: "Search saved links" }),
      "missing",
    );
    expect(
      await ui.findByText("No links found. Try a different search."),
    ).toBeTruthy();
    expect(requests.some((entry) => entry.url.includes("q=missing"))).toBe(
      true,
    );
    await user.clear(ui.getByRole("searchbox", { name: "Search saved links" }));
    expect(await ui.findByText("Link 1")).toBeTruthy();
  });
  it("shares the saved URL with the system share menu", async () => {
    links = [card(1)];
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    const original = Object.getOwnPropertyDescriptor(navigator, "share");
    const share = mock(async () => {});
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: share,
    });
    try {
      await user.click(await ui.findByRole("button", { name: "Share Link 1" }));
      expect(share).toHaveBeenCalledWith({
        title: "Link 1",
        url: "https://example.com/1",
      });
    } finally {
      if (original) Object.defineProperty(navigator, "share", original);
      else Reflect.deleteProperty(navigator, "share");
    }
  });

  it("copies the link when the system share menu is unavailable", async () => {
    links = [card(1)];
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    const originalShare = Object.getOwnPropertyDescriptor(navigator, "share");
    const originalClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const writeText = mock(async () => {});
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      await user.click(await ui.findByRole("button", { name: "Share Link 1" }));
      expect(writeText).toHaveBeenCalledWith("https://example.com/1");
      expect(await ui.findByText("Link copied to clipboard.")).toBeTruthy();
    } finally {
      if (originalShare)
        Object.defineProperty(navigator, "share", originalShare);
      else Reflect.deleteProperty(navigator, "share");
      if (originalClipboard)
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("shows a placeholder when an image is missing or fails to load", async () => {
    links = [card(1), { ...card(2), image: "https://example.com/image.png" }];
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    await ui.findByText("Link 2");
    expect(ui.getAllByText("Today")).toHaveLength(2);
    const figures = ui.container.querySelectorAll("figure");
    const image = figures[1].querySelector("img")!;
    expect(image.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(figures[0].querySelector("svg")).toBeTruthy();
    dom.fireEvent.error(image);
    expect(figures[1].querySelector("img")).toBeNull();
    expect(figures[1].querySelector("svg")).toBeTruthy();
  });

  it("shows an empty shelf and retries a failed list request", async () => {
    failList = true;
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    expect((await ui.findByRole("alert")).textContent).toContain(
      "Could not load",
    );
    failList = false;
    await user.click(ui.getByRole("button", { name: "Retry" }));
    expect(await ui.findByText("No links saved yet.")).toBeTruthy();
  });

  it("opens the form, saves a link, and refreshes the list", async () => {
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    await ui.findByText("No links saved yet.");
    await user.click(ui.getByRole("button", { name: "Save a new link" }));
    const dialog = ui.getByRole("dialog", { name: "Save a new link" });
    expect(dom.document.activeElement).toBe(
      dom.within(dialog).getByLabelText("Link URL"),
    );
    await user.type(
      dom.within(dialog).getByLabelText("Link URL"),
      "https://example.com/new",
    );
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Save link" }),
    );
    expect(await ui.findByRole("link", { name: "New link" })).toBeTruthy();
    expect(requests.find((request) => request.method === "POST")?.body).toBe(
      JSON.stringify({ url: "https://example.com/new" }),
    );
    expect(
      requests
        .filter((request) => request.url.startsWith("/api/links"))
        .every(
          (request) => request.authorization === "Bearer test-session-token",
        ),
    ).toBe(true);
  });

  it("keeps the form open when saving fails", async () => {
    failSave = true;
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    await ui.findByText("No links saved yet.");
    await user.click(ui.getByRole("button", { name: "Save a new link" }));
    const dialog = ui.getByRole("dialog", { name: "Save a new link" });
    await user.type(
      dom.within(dialog).getByLabelText("Link URL"),
      "https://example.com/new",
    );
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Save link" }),
    );
    expect(await dom.within(dialog).findByText("Save failed")).toBeTruthy();
    expect(ui.getByRole("dialog", { name: "Save a new link" })).toBeTruthy();
  });

  it("supports cancellation, reports deletion errors, and deletes after confirmation", async () => {
    links = [card(1)];
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    await user.click(await ui.findByRole("button", { name: "Delete Link 1" }));
    let dialog = ui.getByRole("dialog", { name: "Delete link?" });
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(
      requests.filter((request) => request.method === "DELETE"),
    ).toHaveLength(0);
    await user.click(ui.getByRole("button", { name: "Delete Link 1" }));
    dialog = ui.getByRole("dialog", { name: "Delete link?" });
    failDelete = true;
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Delete" }),
    );
    expect(await dom.within(dialog).findByText("Delete failed")).toBeTruthy();
    failDelete = false;
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Delete" }),
    );
    expect(await ui.findByText("No links saved yet.")).toBeTruthy();
  });

  it("returns to the previous page after deleting the last card", async () => {
    links = Array.from({ length: 21 }, (_, index) => card(index + 1));
    const ui = dom.render(<LinkShelf getToken={getToken} />);
    const user = dom.userEvent.setup({ document: dom.document });
    await user.click(await ui.findByRole("button", { name: "Next" }));
    await user.click(await ui.findByRole("button", { name: "Delete Link 21" }));
    const dialog = ui.getByRole("dialog", { name: "Delete link?" });
    await user.click(
      dom.within(dialog).getByRole("button", { name: "Delete" }),
    );
    expect(await ui.findByRole("link", { name: "Link 1" })).toBeTruthy();
    expect(requests.some((request) => request.url.includes("page=2"))).toBe(
      true,
    );
  });
});
