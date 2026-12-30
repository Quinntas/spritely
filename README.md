<img src="src/web/public/icon.svg" width="64" height="64" alt="">

# spritely

Pixel art and animation for a whole game, from its ground to its menus, painted by the coding agents you already have, checked by the program, finished by you, and exported in batches.

## Install

Get the file for your system. Everything it needs is inside; no account is asked for.

| System | File |
| --- | --- |
| Windows 10 and 11 | [Spritely-Windows-x64.exe](https://github.com/Quinntas/spritely/releases/latest/download/Spritely-Windows-x64.exe) |
| macOS, Apple chip (M1 and later) | [Spritely-macOS-arm64.dmg](https://github.com/Quinntas/spritely/releases/latest/download/Spritely-macOS-arm64.dmg) |
| macOS, Intel | [Spritely-macOS-x64.dmg](https://github.com/Quinntas/spritely/releases/latest/download/Spritely-macOS-x64.dmg) |
| Ubuntu, Debian, Mint | [Spritely-Linux-amd64.deb](https://github.com/Quinntas/spritely/releases/latest/download/Spritely-Linux-amd64.deb) |
| Other Linux | [Spritely-Linux-x86_64.AppImage](https://github.com/Quinntas/spritely/releases/latest/download/Spritely-Linux-x86_64.AppImage) |

The app isn't signed with a paid certificate, so Windows and macOS warn about it the first time.

**Windows**

1. Open `Spritely-Windows-x64.exe`.
2. If "Windows protected your PC" appears, choose **More info**, then **Run anyway**.
3. It installs for your user, without an administrator, and starts. Later you find it in the Start menu.

**macOS**

1. Open the `.dmg` and drag **Spritely** into **Applications**.
2. Open it from Applications. macOS says that it can't check the app; choose **Done**.
3. Go to **System Settings → Privacy & Security**, scroll down to the line about Spritely, and choose **Open Anyway**. This is needed once.

**Ubuntu, Debian, Mint**

```sh
sudo apt install ./Spritely-Linux-amd64.deb
```

**Other Linux**

```sh
chmod +x Spritely-Linux-x86_64.AppImage
./Spritely-Linux-x86_64.AppImage
```

To update, install the newer file over the old one. `SHA256SUMS.txt` on the [release page](https://github.com/Quinntas/spritely/releases/latest) has the checksums.

### Where your sprites are

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\Spritely\data` |
| macOS | `~/Library/Application Support/Spritely/data` |
| Linux | `~/.config/Spritely/data` |

**File → Data folder** opens it, or changes to another one, such as the `data` folder of the browser version. The folder holds `spritely.db` (everything you make) and `vault.key` (which unlocks the saved keys). Copy both for a backup, and give them to nobody. Uninstalling leaves the folder alone.

## Run it in the browser instead

With [Bun](https://bun.sh) 1.5 or later:

```sh
git clone https://github.com/Quinntas/spritely.git
cd spritely
bun install
bun run build
bun start          # http://127.0.0.1:4400
```

The page can only be opened from this computer. Sprites go into `data/`, which is not part of the repository.

| Variable | Meaning |
| --- | --- |
| `PORT` | Port of the server, 4400 unless set |
| `SPRITELY_DATA` | Folder for sprites and accounts, `data/` unless set |
| `SPRITELY_AGENTS` | Which agents Sprite Forge may use, such as `codex,claude`; `none` switches it off |
| `SPRITELY_CODEX`, `SPRITELY_AGY`, `SPRITELY_CLAUDE`, `SPRITELY_PYTHON` | Path of a program, when it isn't found by itself |

## Sprite Forge

This is how Spritely draws unless you choose otherwise. An agent plans the sprite, an image model paints it, and the tools of [Agent Sprite Forge](https://github.com/0x0funky/agent-sprite-forge) read the painting back into real pixels in your palette and size. Spritely finds the agents on your computer and connects by itself; one is enough.

| Agent | Plans | Paints |
| --- | --- | --- |
| [Codex](https://github.com/openai/codex) | yes | yes |
| [Antigravity](https://antigravity.google) (`agy`) | yes | yes |
| [Claude Code](https://claude.com/product/claude-code) | yes | has no image model: Codex paints for it, or Antigravity; when neither can, it writes the pixels itself |

- **Needed**: an agent that is signed in, and [Python](https://www.python.org/downloads/) 3.10 or later for painting. The painting tools (numpy, Pillow, scipy) are installed once, into the data folder. **Model → Connected models** shows what is there and what is missing.
- **Time**: with Codex an item or a tile takes two to six minutes, a person with several animations longer. Antigravity can take a quarter of an hour. Claude Code writing pixels takes under a minute.
- **Your plan**: painting uses up the agent's own allowance quickly. On ChatGPT Plus, one walking person took very roughly a tenth of the five-hour allowance. Antigravity counts pictures separately: on Google AI Pro they were used up after about five, enough for two items, and came back hours later. Before you ask for drawings, the page says how many pictures they may take. When a limit is reached the drawing waits and goes on by itself, and the other agents keep working. What was delivered by then is kept. Give a waiting drawing to Claude Code and it goes on at once: it uses what is painted, or writes the pixels itself when nobody can paint.
- **Your sign-in stays with the agent**: Spritely starts the program its maker published, unchanged, and never reads or keeps its sign-in. You use it under your own account and its terms, so it is meant for you, on your computer, not for a server that others share.
- **What agents may do**: each drawing has a folder of its own. Codex and Antigravity run in their sandbox, without a network, and can write only there. Claude Code has no such sandbox everywhere: its file tools stay in that folder and Python is the only program it may start, but that Python isn't confined.

## Connect another model

Open **Model → Connected models**. Use a subscription or a key; you can connect several and mix them in one batch. These models write the pixels as text, which is faster and lets you watch every row, but looks plainer.

- **ChatGPT plan**: sign in with ChatGPT and use what your plan includes
- **OpenRouter**: sign in, or paste a key
- **OpenAI, Anthropic, Gemini, OpenCode Go**: paste a key
- **Ollama**: models on this computer
- **Any service that speaks the OpenAI format**: address and key

When a plan reaches its limit, its drawings wait and carry on by themselves. Finished frames are kept.

**Drawings at the same time** is set for each connection, from 1 to 10. It is 3 unless you change it, and 1 for Ollama. In Sprite Forge it counts for each agent, so 3 means three with Codex and three with Antigravity. More is quicker and reaches a plan's limit sooner.

## Let your agents use Spritely

An agent that works on your game, such as Claude Code or Codex, can do in Spritely what you can: have sprites drawn, look at them, draw on them, choose takes, export. It reaches Spritely over the Model Context Protocol (MCP), and only from this computer. Spritely has to be running.

```sh
claude mcp add --transport http --scope user spritely http://127.0.0.1:4400/mcp
codex mcp add spritely --url http://127.0.0.1:4400/mcp
```

The desktop app has another port, usually 4410. **Model → Connected models** shows these lines with the right one. For an agent that can only start programs, give it `bun <folder of spritely>/scripts/mcp.ts`; it finds the running Spritely, or takes its address from `SPRITELY_URL`.

- **The look comes first.** An agent can't have anything drawn for a project whose style and palette nobody has set. It is told so, and sets them with `configure_project`.
- **It uses your allowance.** Every drawing an agent asks for counts like your own. `configure_generation` sets the model and how many drawings run at the same time.
- **Animations add up.** An agent can have several animations of one sprite drawn at the same time; each take it uses adds its own.
- **Changes can be taken back.** What an agent draws or changes itself leaves the version before under **File → Versions**. Deleting sprites or projects can't be undone, and an export replaces files of the same name; these tools are marked as destructive, so that an agent can ask you first.
- **Keys stay with you.** No tool shows or takes keys or sign-ins.

## How it works

1. **Look**: describe the style once, and set the palette, the size of a block and the height of people. All of it goes into every request. Reference pictures you add there go along with every drawing, and so do sprites you mark as examples.
2. **Draw**: one description per line makes one sprite per line. Choose the animations, how many versions of each, and which models draw them.
3. **Watch**: Sprite Forge says what it is doing and shows what it has delivered; other models show every pixel as they write it. You can open any drawing while it is being made.
4. **Choose**: a result is a *take*. It never replaces your sprite until you use it. When you turn one down, your remark can become a rule for everything after it.
5. **Correct**: point at what is wrong (see below), draw on it yourself, ask for a change to chosen frames, or add in-between frames, either computed at once or drawn by a model.
6. **Export**: one sprite or hundreds, as a zip or straight into a folder of your game.

### When one thing should look different

The game is medieval, and one enemy is an alien. In the window that draws it, set **Look** to **Its own** and describe what is different. Nothing in the project changes.

- **Style**: your words count before the project's. How pixels are set, light, outline and sizes stay those of the game, so it still fits in.
- **Colours**: the model chooses what fits, or you give it a palette of its own (also from Lospec), or it keeps the project's.
- **References**: only the pictures you choose for it, not those of the project.

A sprite keeps its look for later changes and animations, and its outfits take it over. Change it with **Sprite → A look of its own**, or for several at once in the library. Marked as an example, it is shown only for others that look the same way.

## A whole game

Besides single things and people, some parts of a game have rules of their own. A model draws the picture; what has to be exact, the program does.

| Part | How it is made |
| --- | --- |
| **Ground** | Have a repeating tile drawn, such as earth. **File → New blocks with edges and corners** cuts all 47 blocks out of it (or 16, without inner corners), at once and without a model. The edge can be light and shade, or another tile such as grass, all around or only on top. **Beside it** makes blocks for where one ground passes into another. **Slopes and half blocks** adds those, on the ground and under ceilings, with the blocks that lie beside them: 142 in all. |
| **Armour and clothes** | The kind **Outfit** is worn by a sprite you have. It is drawn over the first frame; the program then carries it through all the others, and a model corrects each one, or not, if you would rather save your allowance. When the body has changed, **Fetch the body again** keeps the outfit on it. The export holds only the outfit, frame for frame with its body. |
| **Backgrounds** | The kind **Background** has a layer for each distance, and each layer its speed. Every layer repeats sideways. The preview lets them pass by as in the game. |
| **Large bosses** | The kind **Boss in parts** is designed whole, then every part is drawn complete on a layer of its own. **Move the parts** makes it breathe, hover, strike or be hit, by turning the parts around their joints. |
| **Menus** | The kind **Interface** makes panels, buttons with their states, slots, bars and tick boxes. Corners and rims stay as they are when the game stretches it; the preview shows it in several sizes. |
| **Letters** | **File → New pixel font** makes a font without a model: capitals of 7, 14 or 21 pixels, in your colours, with outline, shadow and shading if you like, 170 characters with accents. Each is a frame you can draw on. For a character it lacks, add a frame, draw it and choose **Frame → Which character**. |

People and animals still need a choice among takes now and then. Colours off the palette, loose pixels and feet off the ground are put right before you see the take, which says so, and a take whose movement jumps or tears is looked at once more.

Not made here: sound and music.

## Projects and your game's folder

Each game is a project with its own style, palette, references and open sprites. The button at the top left names the project in front and switches to another.

In **Project settings** choose the **project folder**, which is the folder of your game:

- **Export path**: where everything is written, such as `assets/sprites`. It is kept relative to the project folder, so you can move the game.
- **A folder can go elsewhere**: open a folder in the library and press **Change** beside its export path. Everything in it, and in the folders inside it, is written there.
- **Files** shows what else lies in the game's folder. Look at pictures and text, import pictures (a sheet with its frames, when its data lies beside it), or make the open folder the export path. Spritely never changes or deletes anything there except the files an export writes. Hidden files are only counted.


## Remarks on the picture

Press `R`, or the **Remarks** button, and point.

- **Click a part** of the drawing, such as a hat or a sleeve. What lies under the pointer lights up first.
- **Draw** around something or across it. Several lines before you write belong to one remark.
- **Write** what is wrong. `Enter` keeps the remark and lets you make more; `Ctrl+Enter` has it fixed at once.
- **Send** gives all of them to the model: the marked picture with numbers, and each place in words, so a model that can't see pictures knows it too. The result comes as a take.

It works on the drawing, on a take, while comparing takes, and in the library, where one line around several sprites makes the same remark on each. A remark counts for all frames, the animation or one frame, and can be kept as a rule for the whole project. Remarks that aren't sent yet survive a reload.

## Window and keys

The layout is Aseprite's: menus and tabs above, colours at the left, tools at the right of the canvas, layers and frames below. The model has the side panel at the far right: **Ask**, **Takes**, **Checks**.

| Keys | |
| --- | --- |
| `B` `E` `I` `G` | pencil, eraser, eyedropper, paint bucket |
| `L` `U` `Shift+U` | line, rectangle, ellipse |
| `M` `Q` `W` `V` | rectangular selection, lasso, magic wand, move |
| `Z` `H` `1`–`6` `0` | zoom, move the view, zoom steps, fit |
| `X`, right button | swap the two colours, draw with the second one |
| `Enter` `Left` `Right` | play, step through the frames |
| `Alt+N` `Alt+I` `Alt+C` `F2` | new frame, in-betweens, remove frame, new tag |
| `F3` `Tab` `F7` | onion skin, timeline, preview |
| `R` `A` | remarks, ask for a change |
| `F1` | all of them |

## What the checks find

Colours off the palette, washed-out or grey pictures, pictures drawn with 2×2 pixels, loose pixels, people of the wrong height, heads that aren't over the feet, feet that leave the ground, limbs flung out in one frame, repeated frames, jumps, torn rows, visible seams in tiles, blocks and backgrounds, empty or covering layers, borders that show seams when stretched, outfits that slip off the body in a frame, and letters of a font that look the same, are there twice or have no character. Those with one right answer have a repair button. A model that has passes left gets the findings together with a picture of its own work and corrects it.

## Export

| Choice | Files |
| --- | --- |
| Sheet | `name.png`, one row per animation, a grid or a strip |
| Data | `name.json` in Aseprite's format: frames, times, animations, pivot and anchors such as `hand` |
| | Blocks: `meta.terrains` says which frame belongs to which neighbours. Interface: `meta.slices` has the borders, as Aseprite writes them. Fonts: `meta.fonts` has the place and width of every letter, and `name.fnt` says the same in the BMFont format that game engines read. Backgrounds and bosses: `meta.layers` has speeds, joints and what hangs on what |
| Frames | `name/walk-0.png`, … |
| Layers | one sheet per layer |
| GIF | one per animation |
| Text | the pixels as rows of signs |
| Atlas | all chosen sprites packed in one picture with one data file |

**Which block goes where.** For each neighbour that is ground too, add its number from `sides` (a corner counts only when both sides next to it do). `frames` at that sum is the frame.

With slopes, `shapes` lists every shape with its own `frames` and the sides and corners it `fills`; `lower` has two more numbers, for the lower halves of the right and left side. A side counts when this block fills it and the neighbour fills the side facing it, such as its left side for your right one; the lower halves work the same way. A corner counts when all four blocks that touch the point fill it. The sum of what counts is the key in the `frames` of the shape. Slopes are named after the corner that is solid: `se` rises to the right, `sw` to the left, `ne` and `nw` hang from a ceiling.

## The drawing commands

Models other than Sprite Forge write plain text, one command per line, so any language model can draw and every line shows at once:

```
@key a oak1
@key b oak4
@frame 0
@rows 0 0
00|..aaaa..
01|.abbbba.
@frame 1
@copy 0
@move 0 0 8 2 0 1
@anchor hand 6 1 90
@done
```

`src/shared/script.ts` reads them, on the server and in the browser.

## Code

| Folder | Contents |
| --- | --- |
| `src/shared` | sprites, commands, checks, remarks, palettes, in-betweens, sheets |
| `src/server` | Bun server, SQLite, accounts, queue, export; `mcp.ts` has the tools for other agents, `agents.ts` starts Codex, Antigravity and Claude Code, `forge.ts` runs a drawing with them |
| `forge` | what Sprite Forge's agents work with: the skills of Agent Sprite Forge (MIT), the brief, the delivery |
| `src/web` | SolidJS 2 page: `commands.tsx` has all menus and keys, `session.ts` the open sprites, `ui/marking.tsx` the remarks |
| `scripts` | development server, the tools over standard input and output (`mcp.ts`), building the desktop app, the values in `DESIGN.md` |
| `desktop` | the desktop app: starts the server and shows its page in a window |
| `tests` | `bun test tests`; no account needed |

## Working on it

[PRODUCT.md](PRODUCT.md) says who Spritely is for, [DESIGN.md](DESIGN.md) how it looks and behaves.

| Command | |
| --- | --- |
| `bun run dev` | server and a reloading page on http://127.0.0.1:4401 |
| http://127.0.0.1:4401/design.html | with `bun run dev`: every component on one page |
| `bun run typecheck`, `bun test tests` | checks |
| `python -m unittest tests/test_deliver.py` | checks of Sprite Forge's delivery; needs `forge/requirements.txt` |
| `bun run desktop` | the desktop app from the sources |
| `bun run desktop:build` | an installer for the system you are on, in `desktop/release` |
| `node desktop/smoke.ts <program>` | starts a built app and tries it |

To publish a version, raise `version` in `package.json` and push a tag of the same name, such as `v0.2.0`. GitHub then builds the app on Windows, macOS and Linux, installs and tries each one, and puts them on the release page.
