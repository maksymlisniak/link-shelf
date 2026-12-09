import { beforeAll, describe, expect, it } from "bun:test";
import { useTestDom } from "../../../test/dom";

const dom = useTestDom();
let ThemeSelector: typeof import("./ThemeSelector").default;

beforeAll(async () => {
  ThemeSelector = (await import("./ThemeSelector")).default;
});

describe("theme controls", () => {
  it("keeps controls synchronized and applies all three choices", async () => {
    const ui = dom.render(
      <>
        <ThemeSelector />
        <ThemeSelector />
      </>,
    );
    const user = dom.userEvent.setup({ document: dom.document });
    const buttons = (name: string) => ui.getAllByRole("button", { name });
    await user.click(buttons("Dark theme")[0]);
    expect(dom.document.documentElement.dataset.theme).toBe("dark");
    expect(
      buttons("Dark theme").every(
        (button) => button.getAttribute("aria-pressed") === "true",
      ),
    ).toBe(true);
    await user.click(buttons("Light theme")[1]);
    expect(dom.document.documentElement.dataset.theme).toBe("bumblebee");
    expect(
      buttons("Light theme").every(
        (button) => button.getAttribute("aria-pressed") === "true",
      ),
    ).toBe(true);
    await user.click(buttons("System theme")[0]);
    expect(dom.document.documentElement.dataset.theme).toBeUndefined();
    expect(
      buttons("System theme").every(
        (button) => button.getAttribute("aria-pressed") === "true",
      ),
    ).toBe(true);
  });
});
