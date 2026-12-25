// The Worker's session, with Boson, KV and the WebSockets faked. Run: node --test "live/test/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";
import "./assets.mjs";
import { RATE, base64 } from "../src/lib.js";
const { default: worker } = await import("../src/index.js");

class Socket extends EventTarget {
  sent = [];
  accept() {}
  close() {}
  send(data) { this.sent.push(typeof data === "string" ? JSON.parse(data) : data); }
  say(obj) { const ev = new Event("message"); ev.data = JSON.stringify(obj); this.dispatchEvent(ev); }
  types() { return this.sent.filter((m) => m.type).map((m) => m.type); }
  find(type) { return this.sent.find((m) => m.type === type); }
}

/** A KV store; with `full` its writes fail, as they do once the free plan's daily writes are used up. */
function kv({ full = false } = {}) {
  const map = new Map();
  return {
    map,
    async get(k) { return map.get(k) ?? null; },
    async put(k, v) { if (full) throw new Error("KV PUT failed: 429"); map.set(k, v); },
    async getWithMetadata() { return { value: null, metadata: null }; },
  };
}

/** Boson: every question is answered with two seconds of speech; `video` makes the render's response body. */
function boson(video) {
  const calls = { answers: 0, renders: 0 };
  globalThis.fetch = async (url, init) => {
    if (url.includes("/v1/realtime")) {
      const ws = new Socket();
      ws.send = (data) => {
        if (JSON.parse(data).type !== "response.create") return;
        calls.answers++;
        setTimeout(() => {
          ws.say({ type: "response.output_audio_transcript.delta", delta: "Hello there, this is an answer." });
          ws.say({ type: "response.output_audio.delta", delta: base64(new Uint8Array(RATE * 4)) });
          ws.say({ type: "response.done" });
        }, 5);
      };
      return { status: 101, webSocket: ws };
    }
    calls.renders++;
    return new Response(video ? video(init.signal) : new Uint8Array([1, 2, 3]));
  };
  return calls;
}

const OriginalResponse = globalThis.Response;
async function connect(env) {
  let server;
  globalThis.WebSocketPair = function () { server = new Socket(); return [new Socket(), server]; };
  // Node's Response refuses status 101, which a Worker returns for a WebSocket
  globalThis.Response = class extends OriginalResponse { constructor(body, init) { super(body, init?.status === 101 ? { status: 200 } : init); } };
  const request = new Request("https://live.example/talk", { headers: { Origin: "https://site.example", Upgrade: "websocket" } });
  const response = await worker.fetch(request, env, { waitUntil() {} });
  if (server) await until(() => server.find("ready"));
  return { server, response };
}
async function until(done, ms = 3000) {
  for (const end = Date.now() + ms; !done(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const environment = (over = {}) => ({
  ALLOWED_ORIGINS: "https://site.example", LIVE_FOR_VISITORS: "1", BOSON_API_KEY: "k", BOSON_VOICE: "v", VISITOR_SALT: "s",
  STORE_SHELF: "t", DAILY_SECONDS: "300", USAGE: kv(), ANSWERS: kv(), ...over,
});
const secondsUsed = (env) => Number([...env.USAGE.map].find(([k]) => k.startsWith("s:"))?.[1] ?? 0);
const finish = (server) => server.dispatchEvent(new Event("close"));   // clears the session timer

test("a question is answered, and only the seconds spoken are counted", async () => {
  const calls = boson(), env = environment(), { server } = await connect(env);
  server.say({ type: "ask", text: "What is Talkback?" });
  await until(() => server.find("done"));
  assert.deepEqual(calls, { answers: 1, renders: 1 });
  assert.ok(server.find("video") && server.find("video_end"));
  assert.equal(secondsUsed(env), 2);
  finish(server);
});

test("two questions sent back to back: one is answered, the other is told to wait", async () => {
  const calls = boson(), { server } = await connect(environment());
  server.say({ type: "ask", text: "What is Talkback?" });
  server.say({ type: "ask", text: "What did you do at BCI?" });
  await until(() => server.find("done"));
  assert.equal(server.find("error").code, "busy");
  assert.equal(calls.answers, 1);
  finish(server);
});

test("when the counters cannot be written, no live answer is given", async () => {
  const calls = boson(), { server } = await connect(environment({ USAGE: kv({ full: true }) }));
  server.say({ type: "ask", text: "What is Talkback?" });
  await until(() => server.find("limit"));
  assert.deepEqual(calls, { answers: 0, renders: 0 });
  finish(server);
});

test("the day's seconds stop live answers once they are used up", async () => {
  const calls = boson(), env = environment({ DAILY_SECONDS: "2" });
  for (const expected of ["done", "limit"]) {
    const { server } = await connect(env);
    server.say({ type: "ask", text: "What is Talkback?" });
    await until(() => server.find(expected));
    finish(server);
  }
  assert.equal(calls.answers, 1);
});

test("a render that stalls is given up, and the next question is still answered", async () => {
  // one part, then nothing until the request is aborted
  boson((signal) => new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); signal.addEventListener("abort", () => c.error(signal.reason)); } }));
  const { server } = await connect(environment({ RENDER_MS: "100" }));
  server.say({ type: "ask", text: "What is Talkback?" });
  await until(() => server.find("done"));
  assert.equal(server.find("video_end").partial, true);
  boson();
  await new Promise((r) => setTimeout(r, 1600));   // the pause a visitor must leave between questions
  server.say({ type: "ask", text: "What did you do at BCI?" });
  await until(() => server.types().filter((t) => t === "done").length === 2);
  finish(server);
});

test("live answers need the visitor salt", async () => {
  boson();
  const { response } = await connect(environment({ VISITOR_SALT: undefined }));
  assert.equal(response.status, 503);
});
