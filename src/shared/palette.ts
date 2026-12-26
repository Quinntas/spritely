/** Colours: ramps with names, matching by eye (OKLab), and reading palettes from other tools. */

export interface Ramp {
  name: string;
  /** Dark to light, `#rrggbb`. */
  colors: string[];
  use?: string;
}

export type Lab = readonly [number, number, number];

export const hexToRgb = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const rgbToHex = (r: number, g: number, b: number): string =>
  `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;

/** `#abc`, `abcdef`, `#AABBCC` → `#aabbcc`; anything else is undefined. */
export const normalizeHex = (text: string): string | undefined => {
  const raw = text.trim().replace(/^#|^0x/i, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(raw)) return `#${[...raw].map((c) => c + c).join("")}`;
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(raw)) return `#${raw.slice(0, 6)}`;
  return undefined;
};

const linear = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

export const rgbToLab = (r: number, g: number, b: number): Lab => {
  const lr = linear(r);
  const lg = linear(g);
  const lb = linear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

const labCache = new Map<string, Lab>();
export const labOf = (hex: string): Lab => {
  let lab = labCache.get(hex);
  if (!lab) {
    lab = rgbToLab(...hexToRgb(hex));
    if (labCache.size > 20000) labCache.clear();
    labCache.set(hex, lab);
  }
  return lab;
};

export const labDistance = (a: Lab, b: Lab): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export const chromaOf = (hex: string): number => {
  const [, a, b] = labOf(hex);
  return Math.hypot(a, b);
};

export const nearestColor = (hex: string, options: readonly string[]): string => {
  const lab = labOf(hex);
  let best = options[0] ?? hex;
  let distance = Number.POSITIVE_INFINITY;
  for (const option of options) {
    const d = labDistance(lab, labOf(option));
    if (d < distance) {
      distance = d;
      best = option;
    }
  }
  return best;
};

export const paletteColors = (ramps: readonly Ramp[]): string[] => [
  ...new Set(ramps.flatMap((ramp) => ramp.colors)),
];

/** `oak3` → the fourth tone of the ramp `oak`. */
export const colorByName = (ramps: readonly Ramp[], name: string): string | undefined => {
  const match = /^(.*?)[ ._-]?(\d+)$/.exec(name.trim().toLowerCase());
  if (!match) return undefined;
  return ramps.find((r) => r.name.toLowerCase() === match[1])?.colors[Number(match[2])];
};

export const nameOfColor = (ramps: readonly Ramp[], hex: string): string | undefined => {
  for (const ramp of ramps) {
    const tone = ramp.colors.indexOf(hex);
    if (tone >= 0) return `${ramp.name}${tone}`;
  }
  return undefined;
};

/** Groups loose colours into ramps by hue, dark to light, so a flat palette still has names. */
export const groupIntoRamps = (colors: readonly string[]): Ramp[] => {
  const names = ["red", "orange", "yellow", "lime", "green", "teal", "blue", "indigo", "violet", "pink"];
  const buckets = new Map<string, string[]>();
  for (const hex of new Set(colors)) {
    const [, a, b] = labOf(hex);
    const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
    // OKLab hue: red ≈ 29°, yellow ≈ 110°, green ≈ 142°, blue ≈ 264°, pink ≈ 350°.
    const edges: [number, string][] = [
      [12, "pink"], [45, "red"], [80, "orange"], [115, "yellow"], [135, "lime"], [165, "green"],
      [220, "teal"], [272, "blue"], [295, "indigo"], [325, "violet"], [361, "pink"],
    ];
    const name = Math.hypot(a, b) < 0.022 ? "grey" : edges.find(([edge]) => hue < edge)![1];
    buckets.set(name, [...(buckets.get(name) ?? []), hex]);
  }
  return ["grey", ...names]
    .filter((name) => buckets.has(name))
    .map((name) => ({ name, colors: buckets.get(name)!.sort((x, y) => labOf(x)[0] - labOf(y)[0]) }));
};

/**
 * Reads a palette in any common form: our own `name: #… #…` lines, Lospec JSON,
 * GIMP `.gpl`, JASC `.pal`, a `.hex` list, or any text with hex colours in it.
 */
export const parsePalette = (text: string): Ramp[] => {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      if (Array.isArray(json) && json.every((r) => r && typeof r === "object" && "colors" in r)) {
        return (json as Ramp[]).map((r) => ({
          name: String(r.name),
          colors: r.colors.flatMap((c) => normalizeHex(String(c)) ?? []),
          ...(r.use ? { use: String(r.use) } : {}),
        }));
      }
      const list = Array.isArray(json) ? json : (json as { colors?: unknown }).colors;
      if (Array.isArray(list)) return groupIntoRamps(list.flatMap((c) => normalizeHex(String(c)) ?? []));
    } catch {
      /* fall through to plain text */
    }
  }
  const lines = trimmed.split(/\r?\n/);
  const named = lines.flatMap((line): Ramp[] => {
    const match = /^\s*([a-z][\w -]*?)\s*:\s*(.+)$/i.exec(line);
    if (!match) return [];
    const colors = [...match[2].matchAll(/#?\b([0-9a-f]{6})\b/gi)].map((m) => `#${m[1].toLowerCase()}`);
    return colors.length ? [{ name: match[1].toLowerCase().replace(/[\s\d]+/g, ""), colors }] : [];
  });
  if (named.length) return named;
  if (/^(GIMP Palette|JASC-PAL)/i.test(trimmed)) {
    return groupIntoRamps(
      lines.flatMap((line) => {
        const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\b/.exec(line);
        return m ? [rgbToHex(Number(m[1]), Number(m[2]), Number(m[3]))] : [];
      }),
    );
  }
  return groupIntoRamps([...trimmed.matchAll(/#?\b([0-9a-f]{6})\b/gi)].map((m) => `#${m[1].toLowerCase()}`));
};

export const formatPalette = (ramps: readonly Ramp[]): string =>
  ramps.map((r) => `${r.name}: ${r.colors.join(" ")}`).join("\n");

/** The palette a new project starts with: vivid, hue-shifted from cool darks to warm lights. */
export const DEFAULT_PALETTE: Ramp[] = [
  { name: "ink", use: "outlines, night", colors: ["#0e0a18", "#1b1628", "#2c2640", "#443f62", "#666a92", "#949fc0", "#c8d4e4"] },
  { name: "stone", use: "rock, masonry", colors: ["#1a1a28", "#2f3042", "#4a4c5e", "#696c7a", "#8c8f95", "#b3b5b0", "#dcdacb"] },
  { name: "wood", use: "timber, bark, leather", colors: ["#1f1119", "#3d2020", "#603627", "#875232", "#b07444", "#d39d5a", "#eecb82"] },
  { name: "earth", use: "soil, clay, rust", colors: ["#2a1220", "#52202b", "#7d3330", "#a34c36", "#c56b45", "#de9159", "#f2bd80"] },
  { name: "red", use: "cloth, danger", colors: ["#2b0b1e", "#58132c", "#8c1f33", "#bf343a", "#e25d48", "#f58f68", "#ffc79e"] },
  { name: "gold", use: "metal, light, hair", colors: ["#3b1b19", "#733a1c", "#ad661c", "#dc962a", "#f6c244", "#ffe98f", "#fffbdc"] },
  { name: "green", use: "grass, leaves", colors: ["#0f2b38", "#184840", "#2a6b43", "#4a9241", "#83b843", "#c3d85b", "#eff6a3"] },
  { name: "teal", use: "water, magic", colors: ["#0c2433", "#113e52", "#175e75", "#26869c", "#49b4ba", "#89dcd0", "#d1f8e6"] },
  { name: "blue", use: "cloth, sky", colors: ["#13173c", "#1e2d63", "#2a4c90", "#3b77ba", "#5fa6d8", "#97d1ec", "#d6f1f6"] },
  { name: "violet", use: "cloth, dusk", colors: ["#1f102f", "#32204e", "#54337b", "#7d53a8", "#b08bd3", "#d8baeb", "#f4e3fa"] },
  { name: "skin", use: "faces and hands", colors: ["#46202b", "#743829", "#a25146", "#d18160", "#f2b58a", "#ffddb6", "#fff1de"] },
  { name: "linen", use: "cloth, paper, bone", colors: ["#4a3b45", "#7d6c69", "#aa9b8b", "#cfc1a7", "#eae0c6", "#fbf5e1", "#ffffff"] },
];
