<img src="src/web/public/icon.svg" width="64" height="64" alt="">

# spritely

Pixel art and animation for games, drawn by a language model while you watch, checked by the program, finished by you, and exported in batches.

## Run it

```sh
bun install
bun run build
bun start          # http://127.0.0.1:4400
```

`bun run dev` starts the server and a reloading page on http://127.0.0.1:4401. The page can only be opened from this computer.

| Variable | Meaning |
| --- | --- |
| `PORT` | Port of the server, 4400 unless set |
| `SPRITELY_DATA` | Folder for sprites and accounts, `data/` unless set |

`data/` is not part of the repository. It holds `spritely.db` (everything you make) and `vault.key` (which unlocks the saved keys). Copy both for a backup, and give them to nobody.

## Connect a model

Open **Models**. Use a subscription or a key; you can connect several and mix them in one batch.

- **ChatGPT plan**: sign in with ChatGPT and use what your plan includes
- **OpenRouter**: sign in, or paste a key
- **OpenAI, Anthropic, Gemini, OpenCode Go**: paste a key
- **Ollama**: models on this computer
- **Any service that speaks the OpenAI format**: address and key

When a plan reaches its limit, its drawings wait and carry on by themselves. Finished frames are kept.

## How it works

1. **Look**: describe the style once, and set the palette, the size of a block and the height of people. All of it goes into every request. Reference pictures and approved sprites can go along as examples.
2. **Draw**: one description per line makes one sprite per line. Choose the animations, how many versions of each, and which models draw them.
3. **Watch**: pixels appear as the model writes them. You can open any drawing while it is being made.
4. **Choose**: a result is a *take*. It never replaces your sprite until you use it. When you turn one down, your remark can become a rule for everything after it.
5. **Correct**: draw on it yourself, ask for a change to chosen frames, or add in-between frames, either computed at once or drawn by a model.
6. **Export**: one sprite or hundreds, as a zip or straight into a folder of your game.

## What the checks find

Colours off the palette, washed-out or grey pictures, pictures drawn with 2×2 pixels, loose pixels, people of the wrong height, heads that aren't over the feet, feet that leave the ground, limbs flung out in one frame, repeated frames, jumps, torn rows and visible seams in tiles. Those with one right answer have a repair button. A model that has passes left gets the findings together with a picture of its own work and corrects it.

## Export

| Choice | Files |
| --- | --- |
| Sheet | `name.png`, one row per animation, a grid or a strip |
| Data | `name.json` in Aseprite's format: frames, times, animations, pivot and anchors such as `hand` |
| Frames | `name/walk-0.png`, … |
| Layers | one sheet per layer |
| GIF | one per animation |
| Text | the pixels as rows of signs |
| Atlas | all chosen sprites packed in one picture with one data file |

## The drawing commands

Models write plain text, one command per line, so any language model can draw and every line shows at once:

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
| `src/shared` | sprites, commands, checks, palettes, in-betweens, sheets |
| `src/server` | Bun server, SQLite, accounts, queue, export |
| `src/web` | SolidJS 2 page |
| `tests` | `bun test tests`; no account needed |
