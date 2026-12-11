// Draws the pencil outlines of the page once per size and state, instead of filtering them live.
//
// Every .sketch (a card, an alert) and every .btn gets its outline as an image in `--sk-img`
// (wobble.ts makes it), and a `data-sk` attribute that switches the CSS from the straight,
// unwobbled fallback to that image (styles.css, "Signature 1" and "Buttons"). The outline is
// remade when the element changes size, or when a class or a disabled state may have changed
// its line (bolder when pressed, dashed when disabled). The images are cached by everything they
// depend on, so the fifty buttons of the mixer share a handful of them.
//
// The CSS stays the source of truth: the line's width, style and colour and the corner radii are
// read from the element's ::before, as the stylesheet sets them. When the system switches between
// light and night paper (scheme.ts), every outline is drawn again in the new pencil colour.
//
// Only a theme marked `sketched` in the registry (theme.ts: Pastel Hand-Drawn) gets these. Sienna
// Grit and every other theme draw their outlines in CSS: there no element gets an image or
// `data-sk`, and a switch of theme draws or removes them all at once.

import { currentScheme, onSchemeChange, type Scheme } from "./scheme";
import { isSketched, onThemeChange } from "./theme";
import { boxOutline, cssUrl, loopOutline, type Radius } from "./wobble";

const SELECTOR = ".sketch, .btn";
const MAX_CACHE = 400;
const cache = new Map<string, string>();

function cached(key: string, make: () => string): string {
  let v = cache.get(key);
  if (v === undefined) {
    v = cssUrl(make());
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
    cache.set(key, v);
  }
  return v;
}

const px = (v: string) => Number.parseFloat(v) || 0;

/** A corner radius as computed ("12px", "58% 48%"), in px for a W x H box. */
function radius(v: string, W: number, H: number): Radius {
  const [a, b = a] = v.split(" ");
  const one = (s: string, of: number) => (s.endsWith("%") ? (Number.parseFloat(s) / 100) * of : px(s));
  return [one(a, W), one(b, H)];
}

/** The outline image for an element, or null when it has none (a ghost button, a hidden card). */
export function outlineFor(el: HTMLElement): string | null {
  if (!isSketched()) return null;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (w === 0 || h === 0) return null;
  const before = getComputedStyle(el, "::before");
  if (before.display === "none" || before.content === "none") return null;
  // The ::before box: the element's box moved out (or in) by the pseudo-element's insets.
  const W = w - px(before.left) - px(before.right);
  const H = h - px(before.top) - px(before.bottom);
  if (W <= 0 || H <= 0) return null;
  if (el.classList.contains("sketch")) {
    const style = getComputedStyle(el);
    const overshoot = px(style.getPropertyValue("--overshoot"));
    const line = px(style.getPropertyValue("--line"));
    const color = style.getPropertyValue("--color-line").trim();
    return cached(`box|${W}|${H}|${overshoot}|${line}|${color}`, () => boxOutline(W, H, { overshoot, line, color }));
  }
  const width = px(before.borderTopWidth);
  if (width === 0 || before.borderTopStyle === "none") return null;
  const dashed = before.borderTopStyle === "dashed";
  const color = before.borderTopColor;
  const corners = [before.borderTopLeftRadius, before.borderTopRightRadius, before.borderBottomRightRadius, before.borderBottomLeftRadius];
  const radii = corners.map((c) => radius(c, W, H)) as [Radius, Radius, Radius, Radius];
  return cached(`loop|${W}|${H}|${width}|${dashed}|${color}|${corners.join(",")}`, () => loopOutline(W, H, { width, dashed, color, radii }));
}

/**
 * Draw the outlines of these elements: every size and style read first, then every image set.
 * Read and written one element at a time, each write made the next read recompute the page's
 * style: a preset that changes eighteen buttons did it eighteen times.
 */
export function apply(els: Iterable<HTMLElement>, read: (el: HTMLElement) => string | null = outlineFor): void {
  const plan: [HTMLElement, string | null][] = [];
  for (const el of els) plan.push([el, read(el)]);
  for (const [el, url] of plan) {
    if (url === null) {
      if (el.hasAttribute("data-sk")) {
        el.removeAttribute("data-sk");
        el.style.removeProperty("--sk-img");
      }
      continue;
    }
    if (el.style.getPropertyValue("--sk-img") !== url) el.style.setProperty("--sk-img", url);
    if (!el.hasAttribute("data-sk")) el.setAttribute("data-sk", "");
  }
}

/** Start drawing the outlines of everything in `root`, now and as the page changes. */
export function installSketcher(root: HTMLElement = document.body): () => void {
  const resize = new ResizeObserver((entries) => apply(entries.map((e) => e.target as HTMLElement)));
  const watched = new Set<Element>();
  const watch = (el: Element) => {
    if (watched.has(el)) return;
    watched.add(el);
    resize.observe(el, { box: "border-box" }); // its first callback draws it, before the next paint
  };
  const each = (node: Node, fn: (el: Element) => void) => {
    if (!(node instanceof Element)) return;
    if (node.matches(SELECTOR)) fn(node);
    node.querySelectorAll(SELECTOR).forEach(fn);
  };
  each(root, watch);
  const changes = new MutationObserver((records) => {
    const restyled = new Set<HTMLElement>();
    for (const r of records) {
      if (r.type === "childList") {
        r.removedNodes.forEach((n) =>
          each(n, (el) => {
            if (!el.isConnected) {
              resize.unobserve(el);
              watched.delete(el);
            }
          }),
        );
        r.addedNodes.forEach((n) => each(n, watch));
      } else if (r.target instanceof HTMLElement && r.target.matches(SELECTOR)) {
        // A class or a disabled state changed: the line may be bolder, dashed or gone.
        if (watched.has(r.target)) restyled.add(r.target);
        else watch(r.target);
      }
    }
    if (restyled.size > 0) apply(restyled);
  });
  changes.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "disabled", "aria-disabled"] });
  // Light or night paper: the line colour of every outline changed at once, and the other
  // scheme's textures are rasterised the first time it is shown.
  const unscheme = onSchemeChange(() => {
    apply([...watched].filter((el): el is HTMLElement => el.isConnected && el instanceof HTMLElement));
    rasteriseTextures().catch(() => {}); // failing leaves the SVG textures in place
  });
  // Another theme and back: its outlines are CSS; the sketched theme's are drawn here again.
  const untheme = onThemeChange(() => {
    apply([...watched].filter((el): el is HTMLElement => el.isConnected && el instanceof HTMLElement));
    rasteriseTextures().catch(() => {});
  });
  return () => {
    resize.disconnect();
    changes.disconnect();
    unscheme();
    untheme();
  };
}

/**
 * The paper and coloured-pencil textures (design/tokens.css) are small SVG images made of noise
 * (feTurbulence). Drawn as a background, the filter inside them can be run again at each paint;
 * here each one is drawn once into a bitmap at twice its size (sharp on a Retina screen) and the
 * tokens point at that bitmap instead. The pixels are the ones the browser drew from the SVG.
 * Anything failing leaves the SVG in place.
 *
 * Light and night paper have textures of their own (night.css): each scheme is rasterised the
 * first time it is shown, and its bitmaps apply under its own prefers-color-scheme only.
 */
const rasterised = new Set<Scheme>();

export async function rasteriseTextures(names = ["--tex-paper", "--tex-tooth"]): Promise<void> {
  const scheme = currentScheme();
  // Only the sketched theme has textures to draw; they wait until it is shown.
  if (rasterised.has(scheme) || !isSketched()) return;
  rasterised.add(scheme);
  const root = document.documentElement;
  const scale = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
  const rules: string[] = [];
  // Every value is read before the first await: the scheme may change while the images decode.
  const values = names.map((name) => [name, getComputedStyle(root).getPropertyValue(name).trim()] as const);
  for (const [name, value] of values) {
    try {
      const m = /^url\((["']?)(.*)\1\)$/s.exec(value);
      if (!m) continue;
      const img = new Image();
      img.src = m[2].replace(/\\(.)/g, "$1");
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth * scale;
      canvas.height = img.naturalHeight * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!blob) continue;
      rules.push(`${name}: -webkit-image-set(url("${URL.createObjectURL(blob)}") ${scale}x);`);
    } catch {
      // A browser that will not read the SVG back (a tainted canvas): keep the SVG.
    }
  }
  if (rules.length === 0) return;
  // Only in the scheme they were drawn for, and not in forced colours, where the stylesheet
  // turns the textures off.
  const style = document.createElement("style");
  style.dataset.textures = scheme;
  style.textContent = `@media (prefers-color-scheme: ${scheme}) { @media not (forced-colors: active) { :root { ${rules.join(" ")} } } }`;
  document.head.append(style);
}
