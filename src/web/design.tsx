/** The design system on one page, made of the real components. Only the development server has it: `bun run dev`, then /design.html. DESIGN.md has the words. */
import "@fontsource-variable/instrument-sans";
import "./tokens.css";
import "./styles.css";
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import { fromWire, newDoc, toWire } from "../shared/doc.ts";
import type { Project } from "../shared/types.ts";
import { setState, toast } from "./state.ts";
import { Check, Dialog, Field, Icon, IconButton, type IconName, NumberInput, Segments, Toasts } from "./ui/parts.tsx";
import { menuAt, PopupHost } from "./ui/popup.tsx";
import { PathField, ProjectButton } from "./ui/project.tsx";
import { SpriteView } from "./view.tsx";

const ROLES: [string, string[]][] = [
  ["Surfaces", ["bg", "raised", "hover", "press", "well", "stage", "plate"]], ["Edges", ["lit", "shade", "edge", "line"]], ["Text", ["text", "muted", "accent-text", "red", "amber", "green"]],
  ["Fills", ["accent", "accent-hover", "accent-soft", "red-fill", "red-soft", "amber-soft", "green-soft"]],
];
const ICONS: IconName[] = ["home", "folder", "file", "plus", "import", "export", "search", "check", "alert", "close", "up", "down", "more", "refresh", "star", "spark", "palette", "queue", "model", "remark"];
/* long, as other languages are */
const LONG = "Leuchtturmwärterhäuschen mit Nebelhorn und Fahnenmast";

const lantern = () => {
  const doc = newDoc(8, 10);
  doc.colors = ["#0f0a19", "#b8652a", "#f7c65c", "#fff3c4"];
  doc.frames[0].cels[0].set([..."000110000010010001111110122222211234432112344321122222210111111000111100".padEnd(80, "0")].map(Number));
  return fromWire(toWire(doc));
};

const Part = (props: { title: string; children: JSX.Element }) => <section class="stack"><h2>{props.title}</h2>{props.children}</section>;

const Page = () => {
  const [choice, setChoice] = createSignal("edit");
  const [on, setOn] = createSignal(true);
  const [n, setN] = createSignal(16);
  const [path, setPath] = createSignal("assets/sprites");
  const [open, setOpen] = createSignal("");
  const doc = lantern();
  onSettled(() => setState((s) => { s.projects = [{ id: "demo", name: "Lantern Cove", folder: "C:\\games\\lantern-cove", exportDir: "assets/sprites", exportDirs: {} } as unknown as Project]; s.projectId = "demo"; }));
  return (
    <div class="shell">
      <header class="menubar"><img src="/icon.svg" width="18" height="18" alt="" /><ProjectButton entries={() => [{ label: "Lantern Cove", on: true, run: () => {} }, { label: "Night Orchard", on: false, run: () => {} }, "-", { label: "Project settings…", run: () => {} }]} /></header>
      <span />
      <main class="page narrow look">
        <h1>Spritely's design</h1>
        <Part title="Colours">
          <For each={ROLES}>{([name, list]) => <div class="stack tight"><h3>{name}</h3><div class="row wrap"><For each={list}>{(c) => <figure class="stack tight"><span style={{ display: "block", width: "92px", height: "36px", background: `var(--${c})`, border: "1px solid var(--edge)" }} /><figcaption class="small">{c}</figcaption></figure>}</For></div></div>}</For>
        </Part>
        <Part title="Text">
          <h1>Title: a page</h1><h2>Heading: a section or window</h2><p>Body: everything else. <strong>Names and labels are the same size, bolder.</strong> <a href="#text">A link</a></p><p class="hint">Note: what explains a field, 1,024 kB</p><p style={{ "font-size": "var(--mark)" }}>Mark: on the timeline</p>
        </Part>
        <Part title="Buttons">
          <div class="toolbar"><button type="button" class="primary"><Icon name="plus" /> New sprites</button><button type="button"><Icon name="export" /> Export 6 sprites</button><button type="button" class="danger">Delete…</button><button type="button" class="danger filled">Delete 6 sprites</button><button type="button" disabled>Not now</button><button type="button" class="flat"><Icon name="model" /> Flat</button><button type="button" class="link">Change</button></div>
          <div class="toolbar"><IconButton icon="grid" label="Grid" pressed={on()} onClick={() => setOn(!on())} /><IconButton icon="refresh" label="Read again" /><IconButton icon="close" label="Close" disabled /><button type="button" onClick={(e) => menuAt(e, [{ title: "Menu" }, { label: "Open", keys: "Enter", run: () => {} }, { label: "Approved", on: true, run: () => {} }, "-", { label: "Can't be done now", off: true, run: () => {} }])}>A menu…</button></div>
        </Part>
        <Part title="Fields">
          <div class="pair"><Field label="Name" hint="The export calls the file this"><input value="Copper lantern" /></Field><Field label="Kind"><select><option>Item</option><option>Person</option></select></Field></div>
          <PathField label="Export path" hint={`Everything is written to C:\\games\\lantern-cove\\${path().replaceAll("/", "\\")}`} placeholder="assets/sprites" value={path()} onInput={setPath} />
          <div class="row wrap"><Segments label="What to do" value={choice()} onChange={setChoice} options={[{ value: "edit", label: "Change" }, { value: "draw", label: "Draw again" }, { value: "animate", label: "Add animation" }]} /><NumberInput label="Size" min={1} max={256} value={n()} suffix="px" onChange={setN} /></div>
          <Check checked={on()} onChange={setOn}>Only these colours<small>Anything a model draws is moved to the nearest of them</small></Check>
        </Part>
        <Part title="Marks">
          <div class="row wrap"><span class="tag">Default</span><span class="tag accent">2 takes</span><span class="tag amber">Waiting</span><span class="tag green"><Icon name="check" /></span><span class="tag red">Disconnected</span><span class="count">3</span><span class="pulse" /></div>
          <div class="row wrap"><For each={ICONS}>{(i) => <span title={i}><Icon name={i} /></span>}</For></div>
          <p class="callout">A sprite is 256 pixels at most. Cut it into frames, or set the pixel size.</p>
        </Part>
        <Part title="Sprites">
          <div class="cards" style={{ "max-width": "390px" }}>
            <For each={[["Copper lantern", "8×10", ""], [LONG, "8×10, 4 frames", "on"], ["Kettle", "16×16", "blank"]]}>{([name, size, how]) => (
              <article class={["card", { on: how === "on" }]}><span class="card-open"><span class="thumb"><Show when={how !== "blank"}><SpriteView doc={doc} box={112} label={name} /></Show></span><Show when={how === "blank"}><span class="card-blank"><span class="tag">Empty</span></span></Show><span class="card-name" title={name}>{name}</span></span><span class="card-line"><span class="muted">{size}</span><span class="card-status"><Show when={how === "on"}><span class="tag accent">1 take</span></Show><Show when={!how}><span class="tag green"><Icon name="check" /></span></Show></span></span></article>
            )}</For>
          </div>
        </Part>
        <Part title="Lists">
          <ul class="file-list"><li><button type="button" class="branch"><Icon name="file" /><span class="grow">harbour.ts</span><span class="muted size">108 B</span><span class="muted date">30 Dec 2026</span></button></li><li><button type="button" class="branch"><Icon name="file" /><span class="grow">{LONG.replaceAll(" ", "-").repeat(2)}.json</span><span class="muted size">1.2 MB</span><span class="muted date">2 Jan 2026</span></button></li></ul>
        </Part>
        <Part title="Windows and messages">
          <div class="toolbar"><button type="button" onClick={() => setOpen("ask")}>A window that deletes…</button><button type="button" onClick={() => toast("12 files written to 2 folders")}>Something worked</button><button type="button" onClick={() => toast("There is no folder at C:\\games\\mine", { bad: true })}>Something failed</button></div>
          <Show when={open()}><Dialog title="Delete 2 sprites?" onClose={() => setOpen("")} footer={<><button type="button" onClick={() => setOpen("")}>Keep</button><button type="button" class="danger filled" onClick={() => setOpen("")}>Delete</button></>}><p>Copper lantern, {LONG}. Their takes and older versions go too. This can't be undone.</p></Dialog></Show>
        </Part>
      </main>
      <PopupHost /><Toasts />
    </div>
  );
};
render(() => <Page />, document.getElementById("app")!);
