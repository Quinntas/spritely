/** Copies the values of src/web/tokens.css into the head of DESIGN.md. Run it after changing them; tests/design.test.ts looks whether it was. */
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
export const DESIGN = join(root, "DESIGN.md");
export type Tokens = Record<string, string>;

/** The values of each theme. The light one changes only colours, a finger only sizes. */
export const readTokens = async (): Promise<{ dark: Tokens; light: Tokens; touch: Tokens }> => {
  const css = (await Bun.file(join(root, "src/web/tokens.css")).text()).replace(/\/\*[\s\S]*?\*\//g, "");
  const values = (block: string): Tokens => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const cut = (from: string) => { const at = css.indexOf(from); return at < 0 ? "" : css.slice(at, css.indexOf("}", css.indexOf(":root", at))); };
  const dark = values(cut(":root"));
  return { dark, light: { ...dark, ...values(cut("@media (prefers-color-scheme: light)")) }, touch: { ...dark, ...values(cut("@media (pointer: coarse)")) } };
};

export const head = async (): Promise<string> => {
  const { dark, light, touch } = await readTokens();
  const colors = Object.keys(dark).filter((k) => dark[k].startsWith("#"));
  const type = (name: string, weight: number) => `  ${name}:\n    fontFamily: Instrument Sans Variable\n    fontSize: ${dark[name]}\n    fontWeight: ${weight}\n    lineHeight: 1.4`;
  return [
    "---", "name: Spritely", "description: A pixel editor that a model draws in. Grey, square, dense, one magenta.", "colors:",
    ...colors.map((k) => `  ${k}: "${dark[k]}"`), ...colors.filter((k) => light[k] !== dark[k]).map((k) => `  light-${k}: "${light[k]}"`),
    "typography:", type("title", 650), type("heading", 650), type("body", 400), type("note", 400), type("mark", 400),
    "rounded:", "  none: 0px",
    "spacing:", `  control: ${dark.control}`, `  control-touch: ${touch.control}`, `  gap: ${dark.gap}`, `  gap-groups: ${dark["gap-groups"]}`,
    "components:",
    '  button:', '    backgroundColor: "{colors.raised}"', '    textColor: "{colors.text}"', '    rounded: "{rounded.none}"', '    height: "{spacing.control}"',
    '  button-primary:', '    backgroundColor: "{colors.accent}"', '    textColor: "{colors.on-accent}"',
    '  field:', '    backgroundColor: "{colors.well}"', '    textColor: "{colors.text}"',
    '  chosen:', '    backgroundColor: "{colors.accent-soft}"', '    textColor: "{colors.accent-text}"',
    "---",
  ].join("\n");
};

if (import.meta.main) {
  const old = await Bun.file(DESIGN).text();
  await Bun.write(DESIGN, `${await head()}\n${old.slice(old.indexOf("\n---\n", 3) + 5)}`);
  console.log("DESIGN.md has the values of tokens.css");
}
