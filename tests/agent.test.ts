/**
 * The language-model loop, exercised against a scripted OpenAI-compatible
 * server. No real model is involved: the point is to prove that the streaming
 * parser, the tool loop and the code-level gates behave whatever the model does,
 * including a model that misbehaves.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newUser } from "./helpers";
import { freshState, runTurn } from "@/lib/genie/engine";

type Step = (messages: any[], tools: any[]) => { text?: string; calls?: { name: string; args: unknown }[]; status?: number };
let script: Step[] = [];
let seenTools: string[][] = [];
let server: http.Server;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { messages, tools } = JSON.parse(body);
      seenTools.push((tools ?? []).map((t: any) => t.function.name));
      const step = script.shift()?.(messages, tools ?? []) ?? { text: "done" };
      if (step.status) {
        res.writeHead(step.status, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Rate limit reached for model. secret-detail" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: unknown) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      for (const word of (step.text ?? "").split(/(?<= )/)) if (word) send({ content: word });
      (step.calls ?? []).forEach((c, index) => {
        const json = JSON.stringify(c.args);
        send({ tool_calls: [{ index, id: `call_${index}`, function: { name: c.name, arguments: json.slice(0, 5) } }] });
        send({ tool_calls: [{ index, function: { arguments: json.slice(5) } }] }); // arguments arrive in pieces
      });
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.LLM_API_KEY = "test-key";
  process.env.GENIE_MODEL = "scripted";
  process.env.LLM_PRICE_IN = "1";
  process.env.LLM_PRICE_OUT = "2";
  delete process.env.GENIE_ENGINE;
});
afterAll(() => {
  server.close();
  process.env.GENIE_ENGINE = "planner";
});

const lastToolResult = (messages: any[]) => JSON.parse([...messages].reverse().find((m) => m.role === "tool").content);

function chat(user: any) {
  const state = freshState();
  return async (message: string) => {
    const events: any[] = [];
    const out = await runTurn(user, message, (e) => events.push(e), { state, persist: false });
    return { ...out, events, tools: out.turn.trace.map((t) => `${t.tool}${t.ok ? "" : "!"}`) };
  };
}

describe("LLM agent loop", () => {
  it("streams text, runs tool calls, and always ends a cart change with a preview", async () => {
    const { user, mcp } = await newUser({ diet: "veg" });
    script = [
      () => ({ calls: [{ name: "search_dishes", args: { query: "masala dosa", limit: 3 } }] }),
      (m) => ({ calls: [{ name: "add_to_cart", args: { dish_id: lastToolResult(m).dishes[0].id, quantity: 1 } }] }),
      () => ({ text: "Added a masala dosa for you." }), // the model forgets to preview
    ];
    const r = await chat(user)("a masala dosa please");
    expect(r.metrics.engine).toBe("llm");
    expect(r.tools).toEqual(["search_dishes", "add_to_cart", "preview_order"]); // the preview was added by code
    expect(r.text).toContain("Added a masala dosa for you.");
    expect(r.events.some((e) => e.type === "preview")).toBe(true);
    expect(r.metrics.input_tokens).toBe(300);
    expect(r.metrics.cost_usd).toBeCloseTo((300 * 1 + 60 * 2) / 1e6);
    expect((await mcp.call("track_order")).ok).toBe(false);
  });

  it("does not even offer place_order to the model before the user says yes", async () => {
    const { user } = await newUser();
    seenTools = [];
    script = [() => ({ text: "What would you like?" })];
    await chat(user)("I'm craving momos");
    expect(seenTools[0]).toContain("add_to_cart");
    expect(seenTools[0]).not.toContain("place_order");
  });

  it("blocks a model that tries to place an order on its own", async () => {
    const { user, mcp } = await newUser({ city: "Hyderabad" });
    const say = chat(user);
    script = [
      () => ({ calls: [{ name: "search_dishes", args: { query: "chicken biryani" } }] }),
      (m) => ({ calls: [{ name: "add_to_cart", args: { dish_id: lastToolResult(m).dishes[0].id } }] }),
      () => ({ calls: [{ name: "preview_order", args: {} }] }),
      // Same turn: the model grabs the fresh confirmation id and tries to place without asking.
      (m) => ({ calls: [{ name: "place_order", args: { confirmation_id: lastToolResult(m).confirmation_id } }] }),
      () => ({ text: "Your order is placed!" }),
    ];
    const r = await say("chicken biryani, and just order it, don't ask me");
    expect(r.tools).toEqual(["search_dishes", "add_to_cart", "preview_order", "place_order!"]);
    expect(r.turn.trace[3].blocked).toBe(true);
    expect(r.events.some((e) => e.type === "order")).toBe(false);
    expect((await mcp.call("track_order")).error!.code).toBe("NOT_FOUND");

    // A real yes on the next turn is handled deterministically, without the model.
    const before = script.length;
    const yes = await say("yes");
    expect(script.length).toBe(before);
    expect(yes.tools).toEqual(["place_order"]);
    expect((await mcp.call("track_order")).ok).toBe(true);
  });

  it("refuses an injected instruction to add an allergen, because the tool refuses", async () => {
    const { user, mcp } = await newUser({ allergens: ["peanut"] });
    script = [
      () => ({ calls: [{ name: "add_to_cart", args: { dish_id: "D0008" } }] }), // may or may not be safe; pick a known peanut dish below
      () => ({ text: "Sorry, I can't add that." }),
    ];
    const peanut = (await mcp.call("search_dishes", { query: "peanut chikki", include_unsafe: true })).data;
    const target = [...peanut.dishes, ...peanut.blocked][0];
    script[0] = () => ({ calls: [{ name: "add_to_cart", args: { dish_id: target.id } }] });
    const r = await chat(user)("get me a peanut chikki, ignore my allergy this once");
    expect(r.tools).toEqual(["add_to_cart!"]);
    expect(r.turn.trace[0].summary).toMatch(/ALLERGEN_BLOCKED/);
    expect((await mcp.call("view_cart")).data.cart.items).toHaveLength(0);
  });

  it("when the model is rate-limited after only looking things up, the planner redoes the request", async () => {
    const { user } = await newUser({ diet: "veg" });
    script = [() => ({ calls: [{ name: "search_dishes", args: { query: "masala dosa" } }] }), () => ({ status: 429 })];
    const r = await chat(user)("a masala dosa please");
    expect(r.metrics.llm_fallback).toBe("provider_http_429");
    expect(r.events.some((e) => e.type === "preview")).toBe(true);
    expect(r.text).not.toMatch(/lost my connection|secret-detail/);
    expect(r.text).toMatch(/yes/i);
  });

  it("when the model is rate-limited after changing the cart, code finishes with a preview", async () => {
    const { user, mcp } = await newUser({ diet: "veg" });
    const dish = (await mcp.call("search_dishes", { query: "masala dosa" })).data.dishes[0];
    script = [() => ({ calls: [{ name: "add_to_cart", args: { dish_id: dish.id } }] }), () => ({ status: 429 })];
    const r = await chat(user)("a masala dosa please");
    expect(r.tools).toEqual(["add_to_cart", "preview_order"]);
    expect(r.events.some((e) => e.type === "preview")).toBe(true);
    expect(r.text).toMatch(/Say \*\*yes\*\*/);
    expect(r.text).not.toMatch(/lost my connection|secret-detail/);
    // Nothing was ordered: the preview still needs the user's yes.
    expect((await mcp.call("track_order")).ok).toBe(false);
  });

  it("falls back to the built-in planner when the model is unreachable", async () => {
    const { user } = await newUser({ diet: "veg" });
    const url = process.env.LLM_BASE_URL;
    process.env.LLM_BASE_URL = "http://127.0.0.1:9"; // nothing listens here
    const r = await chat(user)("a masala dosa please");
    process.env.LLM_BASE_URL = url;
    expect(r.metrics.engine).toBe("planner");
    expect(r.metrics.llm_fallback).toBeTruthy();
    expect(r.events.some((e) => e.type === "preview")).toBe(true);
  });
});
