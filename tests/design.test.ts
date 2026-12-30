import { expect, test } from "bun:test";
import { join } from "node:path";
import { DESIGN, head, readTokens, type Tokens } from "../scripts/design.ts";

const css = (await Bun.file(join(import.meta.dir, "../src/web/styles.css")).text()).replace(/\/\*[\s\S]*?\*\//g, "");
const { dark, light } = await readTokens();

const light1 = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => { const [x, y] = [light1(a), light1(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

test("DESIGN.md has the values the app uses", async () => {
  const text = await Bun.file(DESIGN).text();
  /* after a change in tokens.css: bun scripts/design.ts */
  expect(text.replaceAll("\r\n", "\n").startsWith(`${await head()}\n`)).toBe(true);
});

test("text can be read on every surface it is used on, in both themes", () => {
  const pairs: [string, string[]][] = [
    ["text", ["bg", "raised", "hover", "press", "well"]], ["muted", ["bg", "raised", "press", "well"]], ["accent-text", ["bg", "raised", "well", "accent-soft"]],
    ["on-accent", ["accent", "accent-hover", "red-fill"]], ["red", ["bg", "raised", "red-soft"]], ["amber", ["bg", "amber-soft"]], ["green", ["bg", "green-soft"]],
  ];
  const weak = (["dark", "light"] as const).flatMap((theme) => { const t: Tokens = theme === "dark" ? dark : light; return pairs.flatMap(([ink, on]) => on.flatMap((s) => { const c = contrast(t[ink], t[s]); return c < 4.5 ? [`${theme}: ${ink} on ${s} ${c.toFixed(2)}`] : []; })); });
  expect(weak).toEqual([]);
});

test("greys have no hue", () => {
  for (const t of [dark, light]) for (const name of ["bg", "raised", "hover", "press", "well", "stage", "lit", "shade", "edge", "line", "text", "muted", "plate"]) expect([name, new Set(t[name].slice(1).match(/../g)).size]).toEqual([name, 1]);
});

test("styles take colours and sizes of text from the tokens", () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
  /* marks on a drawing have to show on every colour, see DESIGN.md */
  const marks = /\.pot|\.clear|\.color-toggle|\.standing|\.count|\.mark-bar|\.toast|input/;
  expect(rules.filter(([who, what]) => /#[0-9a-f]{3,8}\b/i.test(what) && !marks.test(who)).map(([who]) => who)).toEqual([]);
  /* 16px keeps phones from zooming into a field */
  expect(rules.flatMap(([who, what]) => [...what.matchAll(/font-size:\s*([^;]+)/g)].filter((m) => !/^var\(--(title|heading|body|note|mark)\)$|^16px$|^inherit$/.test(m[1].trim())).map((m) => `${who} ${m[1]}`))).toEqual([]);
  expect(rules.filter(([, what]) => /border-radius:(?!\s*0\b)/.test(what)).map(([who]) => who)).toEqual([]);
  const known = new Set([...Object.keys(dark), "depth", "figure", "n", "cell", "names", "d"]);
  expect([...css.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]).filter((name) => !known.has(name))).toEqual([]);
});
