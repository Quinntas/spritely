---
name: Spritely
description: A pixel editor that a model draws in. Grey, square, dense, one magenta.
colors:
  bg: "#3a3a3a"
  raised: "#4a4a4a"
  hover: "#585858"
  press: "#2e2e2e"
  well: "#262626"
  stage: "#1c1c1c"
  lit: "#6a6a6a"
  shade: "#242424"
  edge: "#161616"
  line: "#2a2a2a"
  text: "#f0f0f0"
  muted: "#bcbcbc"
  accent: "#b81fcb"
  accent-hover: "#c32ad6"
  accent-text: "#f2b4fc"
  accent-soft: "#57255f"
  on-accent: "#ffffff"
  red: "#ffa59c"
  red-fill: "#b3261e"
  red-soft: "#5b2623"
  amber: "#f7c65c"
  amber-soft: "#54421a"
  green: "#8fe3a2"
  green-soft: "#23492f"
  plate: "#6e6e6e"
  light-bg: "#d4d4d4"
  light-raised: "#e6e6e6"
  light-hover: "#f4f4f4"
  light-press: "#bdbdbd"
  light-well: "#ffffff"
  light-stage: "#8b8b8b"
  light-lit: "#ffffff"
  light-shade: "#9d9d9d"
  light-edge: "#5c5c5c"
  light-line: "#a8a8a8"
  light-text: "#161616"
  light-muted: "#4a4a4a"
  light-accent: "#a81fb9"
  light-accent-hover: "#bf2fd2"
  light-accent-text: "#86148f"
  light-accent-soft: "#f0c8f6"
  light-red: "#a3211a"
  light-red-soft: "#f9d3cf"
  light-amber: "#6f4800"
  light-amber-soft: "#f7dfa4"
  light-green: "#14612d"
  light-green-soft: "#bfe8cb"
  light-plate: "#8a8a8a"
typography:
  title:
    fontFamily: Instrument Sans Variable
    fontSize: 17px
    fontWeight: 650
    lineHeight: 1.4
  heading:
    fontFamily: Instrument Sans Variable
    fontSize: 14px
    fontWeight: 650
    lineHeight: 1.4
  body:
    fontFamily: Instrument Sans Variable
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.4
  note:
    fontFamily: Instrument Sans Variable
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
  mark:
    fontFamily: Instrument Sans Variable
    fontSize: 11px
    fontWeight: 400
    lineHeight: 1.4
rounded:
  none: 0px
spacing:
  control: 24px
  control-touch: 36px
  gap: 6px
  gap-groups: 12px
components:
  button:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    rounded: "{rounded.none}"
    height: "{spacing.control}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
  field:
    backgroundColor: "{colors.well}"
    textColor: "{colors.text}"
  chosen:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.accent-text}"
---
## Overview

Spritely is a pixel editor first. It looks like one: grey, square, dense, with a lit and a shaded edge on what can be pressed. The sprite is the only thing with colour, apart from one magenta for what is chosen or comes next.

[PRODUCT.md](PRODUCT.md) says who it is for. This file says how it looks and behaves, and why.

| What | Where |
| --- | --- |
| Values: colours, sizes, distances | `src/web/tokens.css`. The head of this file is a copy: `bun scripts/design.ts` makes it, `tests/design.test.ts` compares it |
| Styles | `src/web/styles.css` |
| Shared components | `src/web/ui/parts.tsx`, `project.tsx` (path field, folder chooser), `popup.tsx` (menus), `icons.tsx` |
| Every menu entry and key | `src/web/commands.tsx` |
| All of it on one page | `bun run dev`, then http://127.0.0.1:4401/design.html. It isn't part of the built app |

To change a value, change `tokens.css` and run the script. To add one, first look whether a name below already means it.

## Colors

The greys have **no hue**, so that they don't change how a sprite's colours look. That rule has no exceptions; a bluish grey makes gold look dirtier than it is.

| Name | For |
| --- | --- |
| `bg` | the window itself |
| `raised`, `hover`, `press` | what can be pressed: at rest, under the pointer, held down. `press` is also the strip behind tabs |
| `well` | what is filled in or looked into: fields, lists, the shelf of sprites |
| `stage` | around the drawing surface |
| `plate` | directly behind a sprite. A middle grey, so that dark and light sprites both show |
| `lit`, `shade`, `edge`, `line` | bright inner edge, dark inner edge, border, a quiet line inside a surface |
| `text`, `muted` | what is read; what explains it |
| `accent`, `accent-hover`, `on-accent` | the one next step, and what is chosen right now |
| `accent-soft`, `accent-text` | a place one is in, a switch that is on, links |
| `red`, `amber`, `green`, each with `-soft` | went wrong or destroys; waits or needs a look; approved or in place |
| `red-fill` | only the button that really deletes, and messages of failure |

- One filled magenta button on a page or in a window. In the export window it moves to **Write to folder** once there is a path.
- Colour is never the only sign: a tag has a word, a number or an icon.
- Text on every surface it is used on has a contrast of at least 4.5 to 1, in both themes. The test measures it.
- **Exception**: marks on the drawing (selection, hand points, remarks, the ring around a chosen colour) use black, white or pure magenta. They must show on any colour somebody draws with. They are in `canvas.tsx` and `marking.tsx`, not in the tokens.

## Typography

Instrument Sans in five sizes. Weight does more than size, because everything is close together.

| Name | For |
| --- | --- |
| `title` | the name of a page, once |
| `heading` | a section, the title of a window |
| `body` | everything else; field labels and names are the same size in 600 |
| `note` | hints under fields, sizes and dates, tags |
| `mark` | on the timeline and the colour bar, where the width is given |

Numbers that change or stand in columns use `tabular-nums`. Names that don't fit end in “…” and are complete in the tip. Paths wrap and are never shortened, since their end matters most. Text from files is monospaced.

## Layout

From the top: menus, tabs, the page, the status line. Only the page scrolls, or a part of it.

- **Top left is where one is**: the project, then the menus. Tabs belong to the project.
- **Library**: folders at the left, sprites at the right, and between toolbar and sprites one line that says where this folder is exported.
- **Files**: the way to the folder as links, then folders, pictures and other files, in that order.
- **Pages to read and fill in** (Look, Queue, Models): one column of at most 760 px, in the middle, so that they begin at the same line.
- **A window** decides one thing. 460 px; 880 px with two columns, or for text.

Distances: `gap` between two things one can press, also when one of them has no visible edge. `gap-groups` between fields. Things that touch on purpose: menus, segments of one choice, tones of one ramp, frames of the timeline, rows of a list.

**Sizes.** `control` is the height of everything one presses: 24 px, and 36 px with a finger. Up to 800 px wide there is one menu, which leaves out what can't be done at that moment; folders become a list to choose from; the toolbar wraps; windows come up from the bottom. Above 800 px nothing is hidden. The colours of a ramp are narrower than 24 px on purpose: a whole ramp has to be seen at once, and colours can also be picked from the drawing.

## Elevation & Depth

Depth is an edge, not a blur. Pressable: `lit` at the top left inside, `shade` at the bottom right. Held or chosen: the other way round. What lies over the page (menus, windows, messages) also has a hard shadow without blur. Nothing else has a shadow.

## Shapes

No rounded corners, anywhere. Icons are drawn on 13×13 in `icons.tsx`, with `#` for solid and `+` for a softer tone; they are shown at 13 px, or at 11 and 9 as a mark. Sprites and pictures are enlarged by whole numbers only (`wholeScale`), so that every pixel is a square.

## Components

**Button.** Says what happens: “Export 6 sprites”, not “OK”. “…” at the end when a window comes first. With an icon only when that helps to find it. An `IconButton` has a name for screen readers, which is also its tip. `flat` is for bars, `link` for a small step beside a text.

**Field.** Label above, hint below, in this order also for screen readers. A field saves when it is left, on pages; in windows, with the button. A wrong value keeps what was typed.

**Path field.** Path and **Browse…** on one line, below it the full path it stands for. Inside the project's folder it is kept relative, so the game can be moved. In the desktop app Browse opens the system's window.

**Segments** for two to five short choices, a list for more. **Check** for yes or no, with a second line when the word isn't enough.

**Card.** Sprite on `plate`, name, size, then only what needs attention: takes, problems, approved. An empty drawing says so. The box to select it appears under the pointer, and always with a finger. Selecting brings a bar at the bottom with what can be done with them; on a phone what doesn't fit is under “⋯”.

**Menu.** Opens below its button, or where the pointer is. Arrows, Enter and Escape work, and the keys go back to where they were. A tick stands before what is on.

**Window.** Escape, the cross and a click beside it close it without doing anything. The keys begin in the first field, or in the window itself, not on the cross. Destroying asks in a window of its own that names what goes; **Keep** stands beside the red button.

**Message.** Bottom right, four seconds; nine when it is a failure or offers something. It says what happened and where: “12 files written to 2 folders”.

### States

| | |
| --- | --- |
| Nothing there yet | What this place is for, and the one button that fills it |
| Nothing found | One sentence, so that nobody thinks it is gone |
| Loading | Nothing for what is usually there at once; “Reading…” in windows that wait |
| Going on for minutes | What is being done now and since when, in the queue and on the card |
| Went wrong | What, in words the person can act on, and what to do next. Never a code alone |
| Long names | End in “…” in cards and tabs, wrap in windows |

## Motion

Sprites move, the program doesn't. Windows and menus are there at once. The only moving mark is the dot that says a model is drawing. With reduced motion on, that dot and the sprites in the library stand still.

## Do's and Don'ts

- Do write the way the person talks: “Exports go here”, not “Output directory configured”.
- Do put the reach on the button: how many sprites, which folder.
- Do check a new screen at 390, 810, 900 and 1440 px, in both themes, with a finger and with the keyboard.
- Don't add a colour, a size or a shadow in `styles.css`. The test finds colours and sizes of text.
- Don't put a second magenta button beside the first.
- Don't hide an action behind hovering alone; the right-click menu repeats what is also elsewhere.
- Don't use the names of internal parts, such as “job” or “credential”, on screen.
