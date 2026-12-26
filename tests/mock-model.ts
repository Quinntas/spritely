/** A stand-in for a model provider (chat completions, Responses, model list). */
export interface Seen { path: string; body: any; images: number; text: string }
export type Reply = { status: number; headers?: Record<string, string>; error: object } | { text: string; cut?: boolean; delay?: number };

export const mockModel = (answer: (seen: Seen, count: number) => Reply) => {
  const requests: Seen[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/models")) return Response.json({ data: [{ id: "mock-1", name: "Mock One" }, { id: "text-embedding-9" }] });
      const body: any = await request.json();
      const message = body.messages?.at(-1).content ?? body.input?.at(-1).content;
      const parts = typeof message === "string" ? [{ type: "text", text: message }] : message;
      const seen: Seen = { path, body, images: parts.filter((p: any) => /image/.test(p.type)).length, text: parts.map((p: any) => p.text ?? "").join("\n") };
      requests.push(seen);
      const reply = answer(seen, requests.length);
      if ("error" in reply) return Response.json({ error: reply.error }, { status: reply.status, headers: reply.headers });
      const responses = path.endsWith("/responses");
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({
        async start(controller) {
          const send = (o: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(o)}\n\n`));
          for (const piece of reply.text.match(/[\s\S]{1,23}/g) ?? []) {
            send(responses ? { type: "response.output_text.delta", delta: piece } : { choices: [{ delta: { content: piece } }] });
            if (reply.delay) await Bun.sleep(reply.delay);
          }
          if (!reply.cut) send(responses ? { type: "response.completed", response: {} } : { choices: [{ delta: {}, finish_reason: "stop" }] });
          controller.close();
        },
      }), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, requests, stop: () => server.stop(true) };
};

/** Draws a simple figure into every frame the request may change. */
export const drawAnswer = (seen: Seen): string => {
  if (seen.text.includes("strict art director")) return "@note Looks right.\n@done\n";
  const asked = /Draw frames? ([\d, to]+)\.|only frames? ([\d, to]+)\.|\nFrames? ([\d, to]+) lie/.exec(seen.text);
  const text = asked?.[1] ?? asked?.[2] ?? asked?.[3] ?? "0";
  const frames = text.includes("to") ? (([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))(text.split(" to ").map(Number)) : text.split(", ").map(Number);
  return `@key a wood1 b skin4 c blue3 d blue1 e wood3\n${frames.map((f) => `@frame ${f}\n@clear\n@rect 8 3 6 9 b\n@rect 8 3 6 3 a\n@rect 7 12 8 9 c\n@rect 7 12 2 9 d\n@rect ${8 + (f % 2)} 21 2 9 e\n@rect 12 21 2 9 e\n@anchor hand ${14 + (f % 2)} 19 0\n@anchor shoulder 11 13`).join("\n")}\n@done\n`;
};
