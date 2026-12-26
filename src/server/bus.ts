import type { ServerEvent } from "../shared/types.ts";

type Listener = (event: ServerEvent) => void;
const listeners = new Set<Listener>();
export const publish = (event: ServerEvent): void => { for (const l of listeners) l(event); };
export const subscribe = (listener: Listener): (() => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
