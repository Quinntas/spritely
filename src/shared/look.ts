/** How one sprite looks: as its project says, except where it goes its own way. */
import type { Ramp } from "./palette.ts";
import type { Project } from "./types.ts";

/** What one sprite has instead of the project. What is left out comes from the project. */
export interface OwnLook {
  /** What is different about it. It counts before the project's style, which still says how pixels are set. */
  style?: string;
  /** Its own colours; an empty list leaves them to the model. */
  palette?: Ramp[];
  /** Reference pictures shown instead of those the project always shows. */
  references?: string[];
}

/** A project as one sprite sees it. */
export interface Looked extends Project { own?: string }

export const lookOf = (project: Project, look?: OwnLook): Looked => ({
  ...project,
  ...(look?.style ? { own: look.style } : {}),
  /* colours nobody has chosen can't be the only ones allowed */
  ...(look?.palette ? { palette: look.palette, lock: project.lock && look.palette.length > 0 } : {}),
});

/** Whether two sprites go the same way, so that one can show how the other should look. */
export const sameLook = (a?: OwnLook, b?: OwnLook): boolean => (a?.style ?? "") === (b?.style ?? "") && JSON.stringify(a?.palette) === JSON.stringify(b?.palette);

/** What a sprite with a look of its own begins with: nothing of the project's that would pull it back. */
export const NEW_LOOK: OwnLook = { palette: [], references: [] };
