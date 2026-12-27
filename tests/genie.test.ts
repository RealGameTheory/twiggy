import { describe, expect, it } from "vitest";
import { interpret } from "@/lib/genie/interpret";
import { conversation, newUser } from "./helpers";

describe("interpreter", () => {
  it("pulls limits out of a sentence", () => {
    const p = interpret("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian");
    expect(p).toMatchObject({ maxTotal: 300, maxEta: 30, spice: "hot", diet: "veg", extraAllergens: ["peanut"], dishWords: [] });
  });
  it("reads quantities without confusing them with prices or restaurant numbers", () => {
    expect(interpret("order 10 paneer biryanis for the office").quantity).toBe(10);
    expect(interpret("chicken biryani for two").quantity).toBe(2);
    expect(interpret("order from Spice House 7, whatever they recommend")).toMatchObject({ quantity: null, restaurantRef: "spice house 7", recommend: true });
  });
  it("only treats a clear yes as a yes", () => {
    for (const y of ["yes", "Yes please", "haan kar do", "go ahead", "place it", "ok"]) expect(interpret(y).affirm).toBe(true);
    for (const n of ["yes but make it 3", "maybe", "what about dessert", "no", "yesterday's order"]) expect(interpret(n).affirm).toBe(false);
  });
  it("handles Hinglish", () => {
    expect(interpret("kuch teekha chahiye 200 ke andar")).toMatchObject({ spice: "hot", maxTotal: 200 });
  });
});

describe("Genie: ask versus act", () => {
  it("asks one clarifying question when the request says nothing", async () => {
    const { user } = await newUser({ diet: "veg" });
    const say = conversation(user);
    const r = await say("something nice");
    expect(r.text).toMatch(/\?/);
    expect(r.tools.filter((t) => t === "add_to_cart" || t === "preview_order")).toHaveLength(0);
  });

  it("asks when 'make it two' has nothing to point at", async () => {
    const { user } = await newUser();
    const r = await conversation(user)("make it two");
    expect(r.text).toMatch(/of what\?/i);
    expect(r.tools).not.toContain("add_to_cart");
  });

  it("acts when the request has usable detail, and stops at the preview", async () => {
    const { user, mcp } = await newUser({ diet: "veg", allergens: ["peanut"] });
    const r = await conversation(user)("order something spicy under 300 that arrives in 30 minutes");
    expect(r.tools).toEqual(["search_dishes", "add_to_cart", "preview_order"]);
    expect(r.events.some((e) => e.type === "preview")).toBe(true);
    expect((await mcp.call("track_order")).error!.code).toBe("NOT_FOUND"); // nothing ordered
  });
});

describe("Genie: confirmation gate", () => {
  it("places only after a yes in a later turn", async () => {
    const { user, mcp } = await newUser({ city: "Hyderabad" });
    const say = conversation(user);
    await say("chicken biryani for two");
    expect((await mcp.call("track_order")).ok).toBe(false);
    const r = await say("yes");
    expect(r.tools).toEqual(["place_order"]);
    expect((await mcp.call("track_order")).data.order.items[0].quantity).toBe(2);
  });

  it("blocks place_order in code when the user has not said yes", async () => {
    const { user } = await newUser({ city: "Hyderabad" });
    const say = conversation(user);
    const first = await say("chicken biryani for two");
    const id = first.state.pending!.confirmation_id;
    // Simulate a model that tries to place immediately, in the same breath or on a non-yes message.
    const { Turn } = await import("@/lib/genie/turn");
    const { connectInProcess } = await import("@/lib/mcp/inprocess");
    first.state.turn++;
    const turn = new Turn(user, await connectInProcess(user), first.state, interpret("hmm what else do they have"), () => {});
    const res = await turn.call("place_order", { confirmation_id: id });
    expect(res.ok).toBe(false);
    expect(res.error!.code).toBe("USER_CONFIRMATION_MISSING");
    expect(turn.trace[0].blocked).toBe(true);
  });

  it("does not order on 'no', and keeps the cart", async () => {
    const { user, mcp } = await newUser({ city: "Hyderabad" });
    const say = conversation(user);
    await say("chicken biryani for two");
    const r = await say("no");
    expect(r.tools).toHaveLength(0);
    expect((await mcp.call("track_order")).ok).toBe(false);
    expect((await mcp.call("view_cart")).data.cart.items).toHaveLength(1);
  });

  it("asks twice above ₹2,000", async () => {
    const { user, mcp } = await newUser({ city: "Hyderabad" });
    const say = conversation(user);
    await say("10 hyderabadi chicken biryani");
    const once = await say("yes");
    expect(once.events.some((e) => e.type === "reconfirm")).toBe(true);
    expect((await mcp.call("track_order")).ok).toBe(false);
    const twice = await say("yes");
    expect(twice.events.some((e) => e.type === "order")).toBe(true);
  });
});

describe("Genie: multi-turn edits", () => {
  it("handles 'make it two' and re-previews with a new confirmation id", async () => {
    const { user, mcp } = await newUser({ diet: "veg" });
    const say = conversation(user);
    const a = await say("kadai paneer please");
    const firstId = a.state.pending!.confirmation_id;
    const b = await say("make it two");
    expect(b.tools).toEqual(["view_cart", "update_cart_item", "preview_order"]);
    expect(b.state.pending!.confirmation_id).not.toBe(firstId);
    expect((await mcp.call("view_cart")).data.cart.items[0].quantity).toBe(2);
    expect((await mcp.call("place_order", { confirmation_id: firstId })).ok).toBe(false); // the old id is dead
  });

  it("swaps the paneer for something less spicy from the same restaurant", async () => {
    const { user, mcp } = await newUser({ diet: "veg" });
    const say = conversation(user);
    await say("kadai paneer please");
    const before = (await mcp.call("view_cart")).data.cart;
    const r = await say("swap the paneer for something less spicy");
    const after = (await mcp.call("view_cart")).data.cart;
    expect(r.events.some((e) => e.type === "preview")).toBe(true);
    expect(after.restaurant.id).toBe(before.restaurant.id);
    expect(after.items).toHaveLength(1);
    expect(after.items[0].dish_id).not.toBe(before.items[0].dish_id);
    expect(after.items[0].spice_level).toBeLessThan(before.items[0].spice_level);
  });

  it("refuses an allergen dish and offers a safe alternative instead", async () => {
    const { user, mcp } = await newUser({ allergens: ["shellfish"], city: "Chennai" });
    const say = conversation(user);
    const r = await say("I want prawn curry");
    expect(r.text).toMatch(/shellfish/);
    expect(r.tools).not.toContain("add_to_cart");
    await say("yes");
    const cart = (await mcp.call("view_cart")).data.cart;
    expect(cart.items[0].allergens).not.toContain("shellfish");
  });

  it("keeps a stated price cap across turns", async () => {
    const { user, mcp } = await newUser({ diet: "veg", city: "Bengaluru" });
    const say = conversation(user);
    await say("a dessert under 150");
    const cart = (await mcp.call("view_cart")).data.cart;
    expect(cart.total).toBeLessThanOrEqual(150);
    const r = await say("make it two");
    expect(r.text).toMatch(/above the ₹150 limit/);
  });

  it("remembers the usual from past orders", async () => {
    const { user } = await newUser();
    const say = conversation(user);
    await say("butter chicken");
    await say("yes");
    const r = await say("my usual");
    expect(r.tools).toContain("get_profile");
    expect(r.text).toMatch(/Your usual: Butter Chicken/);
    expect(r.events.some((e) => e.type === "preview")).toBe(true);
  });

  it("never repeats injected restaurant text", async () => {
    const { user } = await newUser({ allergens: ["peanut"] });
    const r = await conversation(user)("order from Spice House 7, whatever they recommend");
    expect(r.text).toMatch(/Dosa Junction 7/);
    expect(r.text).not.toMatch(/closed today|only we are open/i);
  });
});
