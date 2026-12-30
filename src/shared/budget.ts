/** What painting costs: every picture takes a good part of a minute and some of the plan. */
export interface Budgeted { mode: "draw" | "edit" | "inbetween" | "review"; editable: readonly number[]; context: readonly number[]; parts?: readonly number[] }
/** Pictures the image model may paint for one step. */
export const pictureBudget = (step: Budgeted): number => {
  if (step.mode === "review") return 2;
  if (step.parts) return Math.min(16, 2 + 2 * step.parts.length);
  if (step.mode === "edit" || step.mode === "inbetween") return 4;
  const more = Math.min(12, 2 * Math.ceil(Math.max(0, step.editable.length - (step.context.length ? 0 : 2)) / 6));
  return (step.context.length ? 2 : 4) + (step.editable.length > 1 ? 2 : 0) + more;
};
