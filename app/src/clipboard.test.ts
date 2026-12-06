import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

/** Just enough of a page for the copy command: a body, a focus, text boxes. */
function fakePage(copy: (selected: string) => boolean) {
  class Element {
    focused = false;
    focus() {
      page.activeElement = this;
    }
  }
  class Box extends Element {
    value = "";
    style: Record<string, string> = {};
    setAttribute() {}
    select() {
      page.activeElement = this;
    }
    remove() {
      page.boxes = page.boxes.filter((b) => b !== this);
    }
  }
  const page = {
    activeElement: null as Element | null,
    boxes: [] as Box[],
    button: new Element(),
    body: { appendChild: (b: Box) => page.boxes.push(b) },
    createElement: () => new Box(),
    execCommand: (cmd: string) => cmd === "copy" && copy((page.activeElement as Box).value),
  };
  vi.stubGlobal("HTMLElement", Element);
  vi.stubGlobal("document", page);
  return page;
}

describe("copyText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the Clipboard API when it works", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("e|-3-|")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("e|-3-|");
  });

  it("falls back to the copy command when the API is refused, and gives the focus back", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new Error("NotAllowedError")) } });
    let copied = "";
    const page = fakePage((text) => {
      copied = text;
      return true;
    });
    page.button.focus();
    expect(await copyText("tab text")).toBe(true);
    expect(copied).toBe("tab text");
    expect(page.activeElement).toBe(page.button);
    expect(page.boxes).toEqual([]);
  });

  it("says so when nothing could copy", async () => {
    vi.stubGlobal("navigator", {});
    fakePage(() => false);
    expect(await copyText("x")).toBe(false);
  });
});
