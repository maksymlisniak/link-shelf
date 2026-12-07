import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import { useTestDom } from "../../../test/dom";

const dom = useTestDom();
let ExportData: typeof import("./ExportData").default;
const originalFetch = globalThis.fetch;

beforeAll(async () => {
  ExportData = (await import("./ExportData")).default;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("ExportData", () => {
  it("downloads an authenticated bookmark export", async () => {
    const authorizations: (string | null)[] = [];
    globalThis.fetch = mock(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        authorizations.push(new Headers(init?.headers).get("Authorization"));
        return new Response("<!DOCTYPE NETSCAPE-Bookmark-file-1>", {
          headers: { "content-type": "text/html" },
        });
      },
    ) as unknown as typeof fetch;
    const createUrl = spyOn(URL, "createObjectURL").mockReturnValue(
      "blob:test",
    );
    const anchor = dom.document.createElement("a");
    const click = spyOn(
      Object.getPrototypeOf(anchor),
      "click",
    ).mockImplementation(() => {});
    try {
      const ui = dom.render(
        <ExportData getToken={async () => "session-token"} />,
      );
      await dom.userEvent
        .setup({ document: dom.document })
        .click(ui.getByRole("button", { name: "Download bookmarks" }));
      await ui.findByRole("button", { name: "Download bookmarks" });
      expect(authorizations).toEqual(["Bearer session-token"]);
      expect(createUrl).toHaveBeenCalled();
      expect(click).toHaveBeenCalled();
    } finally {
      createUrl.mockRestore();
      click.mockRestore();
    }
  });

  it("shows an error when export fails", async () => {
    globalThis.fetch = mock(async () =>
      Response.json(
        { error: "Export supports up to 10,000 links." },
        { status: 413 },
      ),
    ) as unknown as typeof fetch;
    const ui = dom.render(<ExportData getToken={async () => "token"} />);
    await dom.userEvent
      .setup({ document: dom.document })
      .click(ui.getByRole("button", { name: "Download bookmarks" }));
    expect((await ui.findByRole("alert")).textContent).toBe(
      "Export supports up to 10,000 links.",
    );
  });
});
