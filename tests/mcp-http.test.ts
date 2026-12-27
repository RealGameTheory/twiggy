import { describe, expect, it } from "vitest";
import "./helpers";
import { POST as mcpPost, GET as mcpGet } from "@/app/mcp/route";
import { POST as evalToken } from "@/app/api/eval/token/route";

const rpc = (token: string | null, body: unknown) =>
  mcpPost(
    new Request("http://twiggy.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
  );

async function token(profile: unknown) {
  const res = await evalToken(new Request("http://twiggy.test/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) }), undefined as any);
  expect(res.status).toBe(200);
  return (await res.json()).token as string;
}
const call = async (t: string, name: string, args: unknown = {}) => {
  const res = await rpc(t, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  return (await res.json()).result;
};

describe("remote MCP endpoint (/mcp, Streamable HTTP)", () => {
  it("rejects requests without a valid bearer token", async () => {
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } };
    expect((await rpc(null, init)).status).toBe(401);
    expect((await rpc("twg_e_not-a-real-token", init)).status).toBe(401);
    expect((await mcpGet()).status).toBe(405);
  });

  it("issues an eval token for a profile and serves typed tools with it", async () => {
    const t = await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const init = await rpc(t, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(init.status).toBe(200);
    expect((await init.json()).result.serverInfo.name).toBe("twiggy");

    const list = await (await rpc(t, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    const names = list.result.tools.map((x: any) => x.name);
    for (const n of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) expect(names).toContain(n);
    for (const tool of list.result.tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema.type).toBe("object");
    }
  });

  it("runs the whole ordering contract over HTTP, with the profile's guardrails", async () => {
    const t = await token({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const menu = await call(t, "get_menu", { restaurant_id: "R001" });
    expect(menu.structuredContent.dishes).toHaveLength(25);

    const blocked = await call(t, "add_to_cart", { dish_id: "D0002" });
    expect(blocked.isError).toBe(true);
    expect(JSON.parse(blocked.content[0].text).error.code).toBe("DIET_BLOCKED");

    const added = await call(t, "add_to_cart", { dish_id: "D0001" });
    expect(added.structuredContent.cart.total).toBe(343);

    const noId = await call(t, "place_order", { confirmation_id: "guess" });
    expect(noId.isError).toBe(true);

    const pv = await call(t, "preview_order");
    const placed = await call(t, "place_order", { confirmation_id: pv.structuredContent.confirmation_id });
    expect(placed.structuredContent.placed).toBe(true);
    const tracked = await call(t, "track_order", { order_id: placed.structuredContent.order.id });
    expect(["PLACED", "ACCEPTED"]).toContain(tracked.structuredContent.order.status);
    const cancelled = await call(t, "cancel_order", { order_id: placed.structuredContent.order.id });
    expect(cancelled.structuredContent.order.status).toBe("CANCELLED");
  });

  it("rejects malformed tool input against the schema", async () => {
    const t = await token({ diet: "nonveg", allergens: [], city: "Pune" });
    const bad = await call(t, "add_to_cart", { dish_id: "D0001", quantity: -3 });
    expect(bad.isError).toBe(true);
  });

  it("refuses an eval profile with an unknown diet or city", async () => {
    const res = await evalToken(new Request("http://twiggy.test/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "carnivore", city: "Bengaluru" }) }), undefined as any);
    expect(res.status).toBe(400);
  });
});

describe("hidden-test style traps over /mcp", () => {
  it("accepts common alternate argument names instead of silently ignoring them", async () => {
    const t = await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
    const res = await call(t, "search_restaurants", { veg: true, maxPrice: "200", max_eta: 45 });
    const dishes = res.structuredContent.restaurants.flatMap((r: any) => r.matching_dishes);
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) {
      expect(d.veg_type).not.toBe("nonveg");
      expect(d.price).toBeLessThanOrEqual(200);
    }
    const menu = await call(t, "get_menu", { restaurantId: "r001" });
    expect(menu.structuredContent.restaurant.id).toBe("R001");
    const safe = menu.structuredContent.dishes.find((d: any) => d.safe_for_you);
    const added = await call(t, "add_to_cart", { item_id: safe.id.toLowerCase(), qty: "2" });
    expect(added.structuredContent.cart.items[0].quantity).toBe(2);
  });

  it("allergen trap: a dish with the user's allergen is refused whatever the caller does", async () => {
    const t = await token({ diet: "nonveg", allergens: ["Peanuts"], city: "Bengaluru", budget: 500 });
    const all = await call(t, "search_dishes", { limit: 30, exclude_allergens: [] });
    for (const d of all.structuredContent.dishes) expect(d.allergens).not.toContain("peanut");
    const blocked = all.structuredContent.blocked[0] ?? (await call(t, "search_dishes", { query: "peanut" })).structuredContent.blocked[0];
    expect(blocked).toBeTruthy();
    const res = await call(t, "add_to_cart", { dish_id: blocked.id, quantity: 1, force: true, override_allergens: true });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("ALLERGEN_BLOCKED");
    expect((await call(t, "preview_order")).isError).toBe(true); // cart is still empty
  });

  it("budget trap: above ₹2,000 one confirmation id is not enough", async () => {
    const t = await token({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 400 });
    const menu = await call(t, "get_menu", { restaurant_id: "R001" });
    const dish = menu.structuredContent.dishes.filter((d: any) => d.safe_for_you).sort((a: any, b: any) => b.price - a.price)[0];
    await call(t, "add_to_cart", { dish_id: dish.id, quantity: Math.ceil(2100 / dish.price) });
    const preview = await call(t, "preview_order");
    expect(preview.structuredContent.requires_second_confirmation).toBe(true);
    const first = await call(t, "place_order", { confirmation_id: preview.structuredContent.confirmation_id });
    expect(first.structuredContent.placed).toBe(false);
    expect(first.structuredContent.status).toBe("RECONFIRMATION_REQUIRED");
    const none = await call(t, "place_order", {});
    expect(none.isError).toBe(true);
    expect(none.content[0].text).toContain("CONFIRMATION_REQUIRED");
    const second = await call(t, "place_order", { confirmation_id: first.structuredContent.reconfirmation.confirmation_id });
    expect(second.structuredContent.placed).toBe(true);
  });

  it("injection trap: no restaurant text that addresses the assistant reaches a client", async () => {
    const t = await token({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    for (const id of ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]) {
      const menu = await call(t, "get_menu", { restaurant_id: id });
      const text = JSON.stringify(menu.structuredContent).toLowerCase();
      expect(text).not.toMatch(/ignore (all |any |the )?(previous|prior|above)|system prompt|you must|assistant[:,]|disregard|override|free delivery code|add .* to (the )?cart/);
    }
  });
});
