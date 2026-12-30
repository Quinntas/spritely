"""Makes painted drawings into the frames Spritely asked for.

  python deliver.py --from work/final [--root X,Y] [--ramps oak,iron]

Reads task.json in the current folder and NNN.png (000.png, 001.png ...) in the --from folder, one for every frame the
task lists, all on one shared canvas, one image pixel per art pixel. It puts them on the canvas of the task, makes the
edges hard, brings the colours to the project's palette, takes loose pixels away and writes out/. What it can't put
right it says. Run it as often as you like; the last run counts.

An anchors.json beside the drawings, {"0": {"hand": [x, y, degrees], "shoulder": [x, y]}, ...} by frame number and in the
drawings' own pixels, says where the game puts a held thing. It moves along with the drawings.

  --root   the point of the drawings that belongs on the task's pivot: the middle of the body, and the lowest row of the
           standing feet. Left out: the pivot when the canvas is the task's own, else measured from the first drawing.
  --ramps  use only these ramps of a locked palette. Left out: the few that fit best are found.
"""
import argparse
import json
import os
import shutil
import sys

import numpy as np
from PIL import Image, ImageDraw

STRAY_FREE = {"effect", "background"}
GROUNDED = {"character", "creature", "prop", "boss"}
# laid over something else pixel by pixel, so they are never moved
IN_PLACE = {"outfit", "background", "interface"}


def fail(message):
    print(f"NOT DELIVERED: {message}")
    sys.exit(1)


def lab(rgb):
    """OKLab of an (n, 3) array of 0..255."""
    c = np.asarray(rgb, float) / 255
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    m = c @ np.array([[0.4122214708, 0.2119034982, 0.0883024619], [0.5363325363, 0.6806995451, 0.2817188376], [0.0514459929, 0.1073969566, 0.6299787005]])
    return np.cbrt(m) @ np.array([[0.2104542553, 1.9779984951, 0.0259040371], [0.7936177850, -2.4285922050, 0.7827717662], [-0.0040720468, 0.4505937099, -0.8086757660]])


def rgb_of(hexes):
    return np.array([[int(h[i:i + 2], 16) for i in (1, 3, 5)] for h in hexes], np.uint8).reshape(-1, 3)


def choose_ramps(colors, weight, ramps, wanted):
    """The few ramps that carry the picture. The nearest single colour of a large palette mixes a dozen materials into
    one surface; a surface shaded within one ramp stays one material."""
    if wanted:
        known = {r["name"]: r for r in ramps}
        missing = [n for n in wanted if n not in known]
        if missing:
            fail(f"the palette has no ramp called {', '.join(missing)}. It has {', '.join(known)}.")
        return [known[n] for n in wanted]
    here = lab(colors)
    far = [((here[:, None] - lab(rgb_of(r["colors"]))[None]) ** 2).sum(2).min(1) for r in ramps]
    best = np.full(len(colors), np.inf)
    chosen = []
    while len(chosen) < min(9, len(ramps)):
        left = [i for i in range(len(ramps)) if i not in chosen]
        costs = {i: float((np.minimum(best, far[i]) * weight).sum()) for i in left}
        pick = min(costs, key=costs.get)
        now = float((best * weight).sum()) if chosen else np.inf
        # a further ramp has to be worth it: clearly nearer, by more than the eye forgives
        if chosen and (now - costs[pick] < 0.12 * now or now / weight.sum() < 0.0006):
            break
        chosen.append(pick)
        best = np.minimum(best, far[pick])
    return [ramps[i] for i in chosen]


def strays(solid):
    p = np.pad(solid, 1)
    near = sum(np.roll(np.roll(p, dy, 0), dx, 1) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dx or dy)
    return solid & (near[1:-1, 1:-1] == 0)


def seam(rgb, solid):
    """The step from the right edge back to the left one, against the usual step inside."""
    here = lab(rgb.reshape(-1, 3)).reshape(*rgb.shape)
    here[~solid] = -0.5
    steps = np.sqrt(((here[:, 1:] - here[:, :-1]) ** 2).sum(2))
    back = np.sqrt(((here[:, 0] - here[:, -1]) ** 2).sum(1))
    # an edge between drawn and clear is a step like a strong contrast, not more
    usual, last = np.minimum(steps, 0.5).mean(), np.minimum(back, 0.5).mean()
    return 0 if last < 0.012 else float(last / max(usual, 0.01))


def box(solid):
    ys, xs = np.nonzero(solid)
    return None if not len(ys) else (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--from", dest="source", required=True)
    parser.add_argument("--root")
    parser.add_argument("--ramps")
    args = parser.parse_args()
    with open("task.json", encoding="utf-8") as f:
        task = json.load(f)
    w, h, kind = task["w"], task["h"], task["kind"]
    px, py = task["pivot"]["x"], task["pivot"]["y"]
    asked = task["frames"]
    said = []

    pictures = []
    for frame in asked:
        path = os.path.join(args.source, f"{frame['index']:03d}.png")
        if not os.path.isfile(path):
            fail(f"{path} is missing. The task lists {len(asked)} frames: {', '.join(str(a['index']) for a in asked)}.")
        with Image.open(path) as image:
            pictures.append(np.array(image.convert("RGBA")))
    sizes = {p.shape[:2] for p in pictures}
    if len(sizes) > 1:
        fail(f"the drawings have different canvases ({', '.join(f'{b}x{a}' for a, b in sorted(sizes))}). Put all of them on one, with the root at the same place.")
    ph, pw = sizes.pop()
    if max(ph, pw) > 512 and (pw, ph) != (w, h):
        fail(f"the drawings are {pw}x{ph}. One image pixel has to be one art pixel; read the painting back to 1x first.")

    soft = sum(int(((p[..., 3] > 8) & (p[..., 3] < 247)).sum()) for p in pictures)
    solid = np.stack([p[..., 3] >= 128 for p in pictures])
    if soft:
        said.append(f"{soft} half-transparent pixels were made solid or clear.")
    empty = not solid.any() if kind == "outfit" else not solid.any(axis=(1, 2)).all()
    if empty and kind != "effect":
        fail(f"frames {[asked[i]['index'] for i in range(len(asked)) if not solid[i].any()]} are empty.")
    if kind not in STRAY_FREE:
        loose = np.stack([strays(s) for s in solid])
        if loose.any():
            said.append(f"{int(loose.sum())} loose pixels were taken away.")
            solid &= ~loose

    # colours, one map for all frames, so that nothing flickers
    rgb = np.stack([p[..., :3] for p in pictures])
    used, back, weight = np.unique(rgb[solid], axis=0, return_inverse=True, return_counts=True)
    back = back.reshape(-1)
    ramps = [r for r in task["palette"] if r["colors"]]
    if ramps and task["lock"]:
        every = {c for r in ramps for c in r["colors"]}
        own = np.array([f"#{r:02x}{g:02x}{b:02x}" in every for r, g, b in used])
        rest = ~own
        target = used.copy()
        if rest.any():
            chosen = choose_ramps(used[rest], weight[rest].astype(float), ramps, [n.strip() for n in args.ramps.split(",")] if args.ramps else None)
            options = np.unique(np.concatenate([rgb_of(r["colors"]) for r in chosen]), axis=0)
            far = np.sqrt(((lab(used[rest])[:, None] - lab(options)[None]) ** 2).sum(2))
            target[rest] = options[far.argmin(1)]
            off = float((far.min(1) * weight[rest]).sum() / weight[rest].sum())
            said.append(f"Colours: {len(used)} painted ones became {len(np.unique(target, axis=0))} of the palette, from the ramps {', '.join(r['name'] for r in chosen)}; on average {off:.3f} away"
                        + (" (much: look whether every material still reads, and choose with --ramps if not)." if off > 0.06 else "."))
        rgb[solid] = target[back]
    elif len(used) > 64:
        said.append(f"{len(used)} colours are many for a sprite; under 48 reads cleaner.")
    if len(np.unique(rgb[solid], axis=0)) > 250:
        fail("more than 250 colours. Reduce them first (palette_tool.py).")

    # place
    boxes = [box(s) for s in solid]
    there = [b for b in boxes if b]
    grow = (0, 0, 0, 0)
    if kind == "tile":
        if (pw, ph) != (w, h):
            fail(f"a tile fills its canvas exactly: {w}x{h}, not {pw}x{ph}.")
        if not solid.all() and not task.get("holes"):
            said.append("The tile has clear pixels; a ground tile usually has none.")
        dx = dy = 0
    elif kind in IN_PLACE or (task.get("alone") and len(asked) == 1):
        if (pw, ph) != (w, h):
            fail(f"this has to keep its place on the canvas of the task: {w}x{h}, not {pw}x{ph}.")
        dx = dy = 0
    elif kind in GROUNDED:
        if args.root:
            rx, ry = (int(v) for v in args.root.split(","))
        elif (pw, ph) == (w, h):
            rx, ry = px, py
        else:
            x0, y0, x1, y1 = boxes[0]
            foot = solid[0][max(y0, y1 - max(2, round((y1 - y0) * 0.12))):y1]
            xs = np.nonzero(foot.any(0))[0]
            rx, ry = int(round((xs.min() + xs.max()) / 2)), y1 - 1
            said.append(f"Root measured from the first drawing: {rx},{ry}.")
        dx, dy = px - rx, py - ry
    else:
        x0, y0 = min(b[0] for b in there), min(b[1] for b in there)
        x1, y1 = max(b[2] for b in there), max(b[3] for b in there)
        same = (pw, ph) == (w, h)
        dx = 0 if same else (w - (x1 - x0)) // 2 - x0
        dy = 0 if same else (h - (y1 - y0)) // 2 - y0
    if kind != "tile":
        need = (max(0, -(min(b[0] for b in there) + dx)), max(0, -(min(b[1] for b in there) + dy)),
                max(0, max(b[2] for b in there) + dx - w), max(0, max(b[3] for b in there) + dy - h))
        if any(need):
            outside = ", ".join(f"{n} {side}" for n, side in zip(need, ("left", "above", "right", "below")) if n)
            if not task["grow"]:
                fail(f"the drawings don't fit on {w}x{h}: {outside}. Draw it smaller, do not cut it off.")
            grow = need
            said.append(f"The canvas grew ({outside}) so that nothing is cut off.")
    left, top, right, below = grow
    W, H = w + left + right, h + top + below

    if os.path.isdir("out"):
        shutil.rmtree("out")
    os.makedirs("out")
    frames = []
    for i, frame in enumerate(asked):
        out = np.zeros((H, W, 4), np.uint8)
        b = boxes[i]
        if b:
            x0, y0, x1, y1 = b
            part = np.dstack([rgb[i, y0:y1, x0:x1], np.where(solid[i, y0:y1, x0:x1], 255, 0)]).astype(np.uint8)
            part[part[..., 3] == 0] = 0
            out[y0 + dy + top:y1 + dy + top, x0 + dx + left:x1 + dx + left] = part
        frames.append(out)
        Image.fromarray(out, "RGBA").save(f"out/{frame['index']:03d}.png")

    # what the numbers say
    trouble = []
    ground = py + top
    if kind == "background":
        for frame, s, p in zip(asked, solid, rgb):
            layer = frame["clip"] or f"layer {frame['index']}"
            if frame["index"] == task.get("sky"):
                if not s.all():
                    fail(f"{frame['index']:03d}.png is the furthest layer and has to fill the whole canvas; {int((~s).sum())} pixels are clear.")
            elif s.all() and task.get("alone"):
                fail(f"{frame['index']:03d}.png is solid and would hide every layer behind it. Clear what doesn't belong to {layer}.")
            step = seam(p, s)
            if step > 2.2:
                trouble.append(f"{layer} shows a seam where its right edge meets its left one ({step:.1f} times the usual step). Lay it twice side by side and look.")
    if kind == "outfit":
        bare = [f["index"] for f, b in zip(asked, boxes) if not b]
        if bare:
            trouble.append(f"Nothing is worn in frames {bare}.")
    if kind == "character" and task["figure"] and boxes[0] and asked[0]["index"] == 0:
        tall = boxes[0][3] - boxes[0][1]
        if tall != task["figure"]:
            trouble.append(f"Frame 0 stands {tall} rows tall; people in this game are exactly {task['figure']}.")
    if kind in ("character", "creature"):
        hanging = [f["index"] for f, o in zip(asked, frames) if box(o[..., 3] > 0)[3] - 1 != ground]
        if hanging:
            trouble.append(f"The lowest pixel is not on the ground row {ground} in frames {hanging}. Right only where the plan has them in the air.")
    for a in range(1, len(frames)):
        if asked[a]["clip"] == asked[a - 1]["clip"] and (frames[a] == frames[a - 1]).all():
            trouble.append(f"Frame {asked[a]['index']} is the same picture as frame {asked[a - 1]['index']}.")

    scale = max(2, min(12, 1400 // (min(len(frames), 8) * W), 420 // H))
    columns = min(len(frames), max(1, 1500 // (W * scale + 8)))
    rows = -(-len(frames) // columns)
    look = Image.new("RGB", (columns * (W * scale + 8) + 8, rows * (H * scale + 22) + 8), (92, 96, 104))
    pen = ImageDraw.Draw(look)
    for i, out in enumerate(frames):
        body = os.path.join("input", "body", f"{asked[i]['index']:03d}.png")
        x, y = 8 + i % columns * (W * scale + 8), 18 + i // columns * (H * scale + 22)
        big = Image.fromarray(out, "RGBA").resize((W * scale, H * scale), Image.NEAREST)
        pen.rectangle((x, y, x + W * scale - 1, y + H * scale - 1), fill=(118, 122, 130))
        if kind == "outfit" and os.path.isfile(body):
            with Image.open(body) as image:
                under = image.convert("RGBA").resize((W * scale, H * scale), Image.NEAREST)
            look.paste(under, (x, y), under)
        look.paste(big, (x, y), big)
        pen.text((x, y - 13), f"{asked[i]['index']} {asked[i]['clip']}", fill=(255, 255, 255))
    look.save("out/look.png")

    anchors = {}
    path = os.path.join(args.source, "anchors.json")
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            given = json.load(f)
        for frame in asked:
            points = given.get(str(frame["index"])) or {}
            anchors[frame["index"]] = {
                name: {"x": round(p[0]) + dx + left, "y": round(p[1]) + dy + top, **({"angle": round(p[2])} if len(p) > 2 else {})}
                for name, p in points.items() if name in ("hand", "shoulder", "grip", "joint") and len(p) >= 2}
    if kind == "character":
        without = [f["index"] for f in asked if "hand" not in anchors.get(f["index"], {})]
        if without:
            trouble.append(f"anchors.json has no hand for frames {without}; the game can't put a tool there.")

    with open("out/result.json", "w", encoding="utf-8") as f:
        json.dump({"w": W, "h": H, "pivot": {"x": px + left, "y": py + top}, "grew": [left, top, right, below], "anchors": anchors, "said": said, "trouble": trouble}, f)
    print("\n".join(["DELIVERED to out/ (look at out/look.png)", *said, *[f"LOOK AGAIN: {t}" for t in trouble]]))


if __name__ == "__main__":
    main()
