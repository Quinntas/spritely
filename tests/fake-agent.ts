/** Stands in for Codex, Antigravity, Claude Code and Python: remembers what it was told, and delivers simple frames. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodePng } from "../src/server/png.ts";
import { drawAnswer } from "./mock-model.ts";

const [who, ...args] = process.argv.slice(2);
const notes = process.env.FAKE_AGENT!;
const say = (event: object) => console.log(JSON.stringify(event));
const ID = "11111111-2222-3333-4444-555555555555";

if (args[0] === "-c") console.log(/base_prefix/.test(args[1]) ? "/usr" : "python 3 12");
else if (args[0] === "login") console.log("Logged in using ChatGPT");
else if (args[0] === "auth") console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "nobody@example.com" }));
else if (args[0] === "models") console.log("Fetching available models...\ngemini-x-high\tGemini X (High)\ngemini-x-orchestrator\tOrchestrator");
else {
  const input = await Bun.stdin.text();
  const mode = existsSync(join(notes, "mode")) ? readFileSync(join(notes, "mode"), "utf8") : "";
  const resumed = args.includes("resume") || args.includes("--resume") || args.includes("--conversation");
  appendFileSync(join(notes, "calls"), `${JSON.stringify({ who, args, prompt: input, resumed, cwd: process.cwd(), env: Object.keys(process.env).filter((k) => /^SPRITELY_|_API_KEY$|^CLAUDECODE$/.test(k)) })}\n`);

  if (args.includes("--system-prompt-file")) {
    const { content } = JSON.parse(input).message;
    say({ type: "system", subtype: "init", session_id: ID });
    const answer = drawAnswer({ text: content.map((c: any) => c.text ?? "").join("\n"), images: 0, path: "", body: {} });
    for (const piece of answer.match(/[\s\S]{1,40}/g) ?? []) say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
    say({ type: "result", subtype: "success", is_error: false, result: answer });
    process.exit(0);
  }

  const events = {
    codex: {
      begin: () => say({ type: "thread.started", thread_id: ID }),
      limit: () => say({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 1 second." } }),
      painting: () => say({ type: "item.started", item: { type: "tool_call", tool: "image_generation" } }),
      painted: () => say({ type: "item.completed", item: { type: "tool_call", tool: "image_generation" } }),
      worked: () => say({ type: "item.completed", item: { type: "command_execution", exit_code: 0 } }),
      end: (text: string) => { say({ type: "item.completed", item: { type: "agent_message", text } }); say({ type: "turn.completed", usage: {} }); },
    },
    claude: {
      begin: () => say({ type: "system", subtype: "init", session_id: ID }),
      limit: () => { say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.ceil(Date.now() / 1000) + 1 } }); say({ type: "result", is_error: true, result: "Limit reached" }); },
      painting: () => say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `"python" "skills/cli_media.py" image --route codex-cli` } }] } }),
      painted: () => say({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } }),
      worked: () => say({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } }),
      end: (text: string) => { say({ type: "assistant", message: { content: [{ type: "text", text }] } }); say({ type: "result", is_error: false, result: text }); },
    },
    agy: {
      begin: () => say({ event: "init", conversation_id: ID, init: {} }),
      limit: () => say({ event: "result", result: { status: "ERROR", error: "RESOURCE_EXHAUSTED: quota, resets in 1 second" } }),
      painting: () => say({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "subagent", tool_name: "invoke_subagent" } }),
      painted: () => say({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "subagent", tool_name: "invoke_subagent" } }),
      worked: () => say({ event: "step_update", step_update: { step_index: 2, state: "DONE", step_type: "tool", tool_name: "run_command" } }),
      end: (text: string) => {
        say({ event: "step_update", step_update: { step_index: 3, state: "ACTIVE", step_type: "agent_response", text_delta: text.slice(0, 9) } });
        say({ event: "step_update", step_update: { step_index: 3, state: "DONE", step_type: "agent_response", text_delta: text.slice(9) } });
        say({ event: "result", result: { status: "SUCCESS", response: `I look at the task.\n${text}` } });
      },
    },
  }[who as "codex" | "claude" | "agy"];

  events.begin();
  if (mode === "limit") { events.limit(); process.exit(1); }
  /* its allowance is gone for hours: at once with a painting left behind, in the second look, or right after it delivered */
  const spent = () => { say({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 3h." } }); process.exit(1); };
  if (mode === "limit-painted") { mkdirSync("work", { recursive: true }); writeFileSync("work/paint.png", "a painting"); spent(); }
  if (mode === "limit-second" && resumed) spent();
  events.painting();
  if (mode === "slow") await Bun.sleep(60_000);
  events.painted();
  if (mode === "painter-spent") { events.end("The painter's quota is used up and resets in 3h."); process.exit(0); }
  if (mode !== "nothing" || resumed) {
    const task = JSON.parse(readFileSync("task.json", "utf8"));
    /* the first delivery is three rows too short, and needs two more columns at the left */
    const short = resumed ? 0 : 3, left = task.alone ? 0 : 2;
    const [w, h] = [task.w + left, task.h];
    mkdirSync("out", { recursive: true });
    const anchors: Record<string, object> = {};
    const colors = task.palette[0].colors.map((c: string) => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16)));
    for (const { index } of task.frames) {
      const rgba = new Uint8Array(w * h * 4);
      /* a layer, part or piece of clothing: a block of its own at a place of its own; the furthest layer fills everything */
      if (task.alone) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (index === task.sky || (y >= 3 && y < 8 && x >= 4 + (index % 4) && x < 10 + (index % 4))) rgba.set([...colors[(x + y) % 3], 255], (y * w + x) * 4); }
      else for (let y = task.pivot.y - task.figure + 1 + short; y <= task.pivot.y; y++)
        for (let x = 6; x < 14 + (index % 3); x++) rgba.set([...colors[(x + y) % 3], 255], (y * w + x + left) * 4);
      writeFileSync(`out/${String(index).padStart(3, "0")}.png`, encodePng({ w, h, rgba }));
      anchors[index] = task.kind === "boss" ? { joint: { x: 5 + (index % 4), y: 6 } } : { hand: { x: 12 + left, y: 20, angle: 90 } };
    }
    writeFileSync("out/result.json", JSON.stringify({ w, h, pivot: { x: task.pivot.x + left, y: task.pivot.y }, grew: [left, 0, 0, 0], anchors, said: [], trouble: [] }));
  }
  events.worked();
  if (mode === "limit-delivered") spent();
  events.end(resumed ? "Made him as tall as the others." : "A guard in a blue coat. The face is small.");
}
