# Sprite Forge in Spritely

- `skills/`: [Agent Sprite Forge](https://github.com/0x0funky/agent-sprite-forge) by 0x0funky, MIT (`skills/LICENSE`), version 1.2.0, commit `a551eba`, unchanged. `codeart2d` is left out: Spritely never asks for code-drawn art. To update, copy the four folders again and change this line.
- `DIRECTOR.md`: what the agent is told before the task itself.
- `deliver.py`: makes what was painted into frames of the project: size, ground line, palette, hard edges.
- `requirements.txt`: Python packages, installed once into the data folder.

`src/server/forge.ts` runs all this through Codex, Antigravity or Claude Code; `src/server/agents.ts` says how each is started and what it may do.
