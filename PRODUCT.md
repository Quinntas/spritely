# Spritely

Pixel art and animation for a game, drawn by a language model and corrected by the person who makes the game. It runs on that person's own computer, as a page in the browser or as a desktop app.

What is marked *assumed* comes from the code and from use by its author, not from watching other people.

## Who uses it

One person per computer, usually a developer who makes a small game alone. There are no accounts, roles or permissions: whoever opens it may do everything.

- Knows the game and what it needs. Often can't draw, or not in this amount *(assumed)*.
- Knows editors and shortcuts. The drawing part therefore works like Aseprite, down to its keys.
- Has from a handful to a few thousand sprites; the first real project has over 2,600.
- Works with a mouse and keyboard at a desk. A phone is for looking, deciding and asking *(assumed)*, so everything must be reachable there, not equally quick.

## What they come to do

| Situation | Decision in the design | It works when |
| --- | --- | --- |
| Needs twenty items in one style | One line per thing in one window; Look goes into every request | Twenty takes lie ready without another question |
| A drawing takes minutes, or a plan's limit is reached | The queue says what happens and when it goes on; nothing has to stay open | Closing the app loses nothing |
| One detail is wrong | Remarks: point at it on the picture and write | The next take changes that and leaves the rest |
| Has several takes | A take never replaces the sprite by itself; older versions are kept | Every choice can be taken back |
| Works on more than one game | The project in front is named at the top left of every page, and the others are one click away | Nobody draws or exports into the wrong game |
| Wants the sprites in the game | A project has the game's folder and an export path; a folder of the library can have its own | After the first time, exporting is one window and one button |
| Wonders what the game has already | Files shows the game's folder, and brings its pictures in | An old sheet becomes a sprite without leaving the app |

## What mistakes cost

- **Exporting replaces files of the same name in the game.** The window says where everything goes, with the full path, and says that files are replaced. Two sprites that would become the same file stop the export before anything is written.
- **Deleting a sprite or project can't be undone.** It is asked about, names what goes, and the button that does it is red. Files in the game's folder are never deleted.
- **A plan's allowance is used up.** The number of drawings stands on the button that starts them.
- **A model that is billed by use is chosen without wanting it.** That never happens by itself.

## Commitments

- British English, plain and short. Things are called what the person calls them: sprite, take, look, remark. No names of the program's own parts.
- Dark and light, as the system is set.
- Everything stays on the computer except what a chosen model has to see.
- Windows, macOS and Linux. In the browser it is tried with Chromium; Firefox and Safari are not tested.

## Not known

- Whether people who never used Aseprite find the drawing tools.
- How often phones are used at all.
- Whether more than about ten projects occur; the selector is a plain list.
