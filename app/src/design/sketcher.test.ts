import { describe, expect, it } from "vitest";
import { apply } from "./sketcher";

/** Just enough of an element for apply(): its inline style and attributes, with a log. */
function fakeElement(name: string, log: string[]) {
  const style = new Map<string, string>();
  const attrs = new Set<string>();
  return {
    name,
    style: {
      getPropertyValue: (k: string) => style.get(k) ?? "",
      setProperty: (k: string, v: string) => (log.push(`write ${name}`), style.set(k, v)),
      removeProperty: (k: string) => (log.push(`write ${name}`), style.delete(k)),
    },
    hasAttribute: (k: string) => attrs.has(k),
    setAttribute: (k: string) => attrs.add(k),
    removeAttribute: (k: string) => attrs.delete(k),
  };
}

describe("drawing the outlines", () => {
  it("reads every element before it writes any, so the page's style is computed once", () => {
    const log: string[] = [];
    const els = ["a", "b", "c"].map((n) => fakeElement(n, log));
    const read = (el: HTMLElement) => {
      const name = (el as unknown as { name: string }).name;
      log.push(`read ${name}`);
      return name === "b" ? null : `url(${name})`;
    };
    apply(els as unknown as HTMLElement[], read);
    expect(log).toEqual(["read a", "read b", "read c", "write a", "write c"]);
    expect(els[0].style.getPropertyValue("--sk-img")).toBe("url(a)");
    expect(els[0].hasAttribute("data-sk")).toBe(true);
    expect(els[1].hasAttribute("data-sk")).toBe(false); // no outline: the straight fallback stays
  });

  it("leaves an outline that has not changed as it is", () => {
    const log: string[] = [];
    const el = fakeElement("a", log);
    apply([el as unknown as HTMLElement], () => "url(a)");
    log.length = 0;
    apply([el as unknown as HTMLElement], () => "url(a)");
    expect(log).toEqual([]);
  });
});
