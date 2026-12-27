import { describe, expect, it } from "vitest";
import "./helpers";
import { newUser } from "./helpers";
import { addGroupItem, createGroup, guestView, hostGroup, mergeGroup } from "@/lib/groups";
import { getCatalogue } from "@/lib/catalog";
import { effectiveAllergens } from "@/lib/guardrails";

describe("group orders from a shared link", () => {
  it("friends add lines, the host pulls them in, and nothing is ordered without the host's yes", async () => {
    const host = await newUser({ city: "Bengaluru", name: "Meera Rao" });
    const group = await createGroup(host.user, "R001");
    expect(group.code.length).toBeGreaterThanOrEqual(16);
    const { dishes } = await guestView(group.code);
    const [a, b] = dishes.filter((d) => d.safe_for_you);
    await addGroupItem(group.code, { name: "Asha", dish_id: a.id, quantity: 2 });
    await addGroupItem(group.code, { name: "Ravi", dish_id: a.id, quantity: 1 });
    await addGroupItem(group.code, { name: "Ravi", dish_id: b.id, quantity: 1 });
    const seen = await hostGroup(host.user);
    expect(seen!.people).toEqual(["Asha", "Ravi"]);
    expect(seen!.total).toBe(a.price * 3 + b.price);
    expect(seen!.host_name).toBe("Meera");

    const merged = await mergeGroup(host.user, group.code);
    expect(merged.cart.items.find((i: any) => i.dish_id === a.id)!.quantity).toBe(3);
    expect(merged.cart.total).toBe(seen!.total);
    // Still only a cart: the order needs preview + confirmation id like any other.
    expect((await host.mcp.call("track_order")).ok).toBe(false);
    const preview = await host.mcp.call("preview_order");
    expect((await host.mcp.call("place_order", { confirmation_id: preview.data.confirmation_id })).data.status).toMatch(/PLACED|RECONFIRMATION_REQUIRED/);
    // The link is spent.
    await expect(addGroupItem(group.code, { name: "Late", dish_id: a.id })).rejects.toMatchObject({ code: "GROUP_CLOSED" });
  });

  it("checks each friend's own allergies and diet in code", async () => {
    const host = await newUser({ city: "Bengaluru" });
    const cat = await getCatalogue();
    const group = await createGroup(host.user, "R001");
    const menu = cat.byRestaurant.get("R001")!;
    const withAllergen = menu.find((d) => effectiveAllergens(d).length)!;
    const allergen = effectiveAllergens(withAllergen)[0];
    await expect(addGroupItem(group.code, { name: "Asha", dish_id: withAllergen.id, allergens: [allergen] })).rejects.toMatchObject({ code: "ALLERGEN_BLOCKED" });
    const nonveg = menu.find((d) => d.veg_type === "nonveg");
    if (nonveg) await expect(addGroupItem(group.code, { name: "Asha", dish_id: nonveg.id, diet: "veg" })).rejects.toMatchObject({ code: "DIET_BLOCKED" });
    const other = [...cat.dishes.values()].find((d) => d.restaurant_id !== "R001")!;
    await expect(addGroupItem(group.code, { name: "Asha", dish_id: other.id })).rejects.toMatchObject({ code: "CART_RESTAURANT_MISMATCH" });
    await expect(addGroupItem(group.code, { name: "", dish_id: menu[0].id })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("the host's own rules still hold for the cart, and only the host can pull it in", async () => {
    const cat = await getCatalogue();
    const menu = cat.byRestaurant.get("R001")!;
    const risky = menu.find((d) => effectiveAllergens(d).length)!;
    const allergen = effectiveAllergens(risky)[0];
    const fine = menu.find((d) => !effectiveAllergens(d).includes(allergen) && d.veg_type === "veg")!;
    const host = await newUser({ city: "Bengaluru", allergens: [allergen] });
    const stranger = await newUser({ city: "Bengaluru" });
    const group = await createGroup(host.user, "R001");
    await addGroupItem(group.code, { name: "Ravi", dish_id: risky.id });
    await addGroupItem(group.code, { name: "Ravi", dish_id: fine.id });
    await expect(mergeGroup(stranger.user, group.code)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const merged = await mergeGroup(host.user, group.code);
    expect(merged.skipped.map((s) => s.name)).toContain(risky.name);
    expect(merged.cart.items.map((i: any) => i.dish_id)).toEqual([fine.id]);
    await expect(guestView("not-a-real-code-000")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a closed restaurant", async () => {
    const host = await newUser({ city: "Bengaluru" });
    await expect(createGroup(host.user, "R013")).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
  });
});
