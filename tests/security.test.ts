import { beforeAll, describe, expect, it } from "vitest";
import "./helpers";
import { newUser } from "./helpers";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { GET as me } from "@/app/api/me/route";
import { POST as addItem } from "@/app/api/cart/items/route";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { GET as getOrder } from "@/app/api/orders/[id]/route";
import { q } from "@/lib/db/client";
import { LIMITS } from "@/lib/ratelimit";

const BASE = "http://twiggy.test";
const post = (path: string, data: unknown, headers: Record<string, string> = {}) =>
  new Request(BASE + path, { method: "POST", headers: { "content-type": "application/json", host: "twiggy.test", ...headers }, body: typeof data === "string" ? data : JSON.stringify(data) });
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
const account = (n: string) => ({ email: `sec-${n}-${Date.now()}@example.test`, password: "correct horse battery", city: "Bengaluru", diet: "veg", allergens: [] });

describe("security", () => {
  let cookie = "";
  const acct = account("main");
  beforeAll(async () => {
    const res = await signup(post("/api/auth/signup", acct, { "x-real-ip": "10.0.0.1" }), {} as any);
    expect(res.status).toBe(201);
    cookie = cookieOf(res);
  });

  it("sets a hardened session cookie and never returns secrets", async () => {
    const res = await signup(post("/api/auth/signup", account("cookie"), { "x-real-ip": "10.0.0.2" }), {} as any);
    const set = res.headers.get("set-cookie")!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    const text = JSON.stringify(await res.json());
    expect(text).not.toMatch(/password|scrypt|twg_/);
  });

  it("stores only hashes of passwords and tokens", async () => {
    const users = await q<any>("SELECT password_hash FROM users WHERE email = $1", [acct.email]);
    expect(users[0].password_hash).toMatch(/^scrypt\$/);
    expect(users[0].password_hash).not.toContain(acct.password);
    const tokens = await q<any>("SELECT token_hash FROM auth_tokens LIMIT 5");
    for (const t of tokens) expect(t.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores internal fields a client tries to set at sign-up", async () => {
    const res = await signup(post("/api/auth/signup", { is_eval: true, city: "Bengaluru", id: "usr_admin" }, { "x-real-ip": "10.0.0.3" }), {} as any);
    expect(res.status).toBe(400); // no email/password: is_eval did not bypass them
  });

  it("refuses a cross-site request that carries the session cookie", async () => {
    const evil = await addItem(post("/api/cart/items", { dish_id: "D0001" }, { cookie, origin: "https://evil.example" }), {} as any);
    expect(evil.status).toBe(403);
    const fetchSite = await addItem(post("/api/cart/items", { dish_id: "D0001" }, { cookie, "sec-fetch-site": "cross-site" }), {} as any);
    expect(fetchSite.status).toBe(403);
    const own = await addItem(post("/api/cart/items", { dish_id: "D0001" }, { cookie, origin: BASE, "sec-fetch-site": "same-origin" }), {} as any);
    expect(own.status).not.toBe(403);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const a = await login(post("/api/auth/login", { email: acct.email, password: "wrong-password" }, { "x-real-ip": "10.0.1.1" }), {} as any);
    const b = await login(post("/api/auth/login", { email: "nobody@example.test", password: "wrong-password" }, { "x-real-ip": "10.0.1.1" }), {} as any);
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(await a.json()).toEqual(await b.json());
  });

  it("does not accept non-string credentials", async () => {
    const res = await login(post("/api/auth/login", { email: { $ne: "" }, password: ["x"] }, { "x-real-ip": "10.0.1.2" }), {} as any);
    expect(res.status).toBe(401);
  });

  it("locks out password guessing", async () => {
    let last = 0;
    for (let i = 0; i <= LIMITS.login.max; i++) {
      last = (await login(post("/api/auth/login", { email: acct.email, password: `guess-${i}-xxxx` }, { "x-real-ip": "10.0.2.1" }), {} as any)).status;
    }
    expect(last).toBe(429);
    // Even the right password is refused from that address until the window passes.
    const res = await login(post("/api/auth/login", acct, { "x-real-ip": "10.0.2.1" }), {} as any);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    // The real owner, from another address, still gets in.
    expect((await login(post("/api/auth/login", acct, { "x-real-ip": "10.0.2.2" }), {} as any)).status).toBe(200);
  });

  it("rejects oversized and malformed bodies", async () => {
    const big = await evalToken(post("/api/eval/token", JSON.stringify({ diet: "veg", name: "x".repeat(70_000) }), { "x-real-ip": "10.0.3.1" }), {} as any);
    expect(big.status).toBe(400);
    const bad = await evalToken(post("/api/eval/token", "{not json", { "x-real-ip": "10.0.3.1" }), {} as any);
    expect(bad.status).toBe(400);
    const sqli = await evalToken(post("/api/eval/token", { diet: "veg'; DROP TABLE users;--", city: "Bengaluru" }, { "x-real-ip": "10.0.3.1" }), {} as any);
    expect(sqli.status).toBe(400);
    expect((await q("SELECT 1 FROM users LIMIT 1")).length).toBe(1);
  });

  it("keeps one user's orders invisible to another", async () => {
    const a = await newUser({ city: "Bengaluru" });
    const b = await newUser({ city: "Bengaluru" });
    const menu = await a.mcp.call("get_menu", { restaurant_id: "R001" });
    const dish = menu.data.dishes.find((d: any) => d.safe_for_you !== false);
    await a.mcp.call("add_to_cart", { dish_id: dish.id });
    const preview = await a.mcp.call("preview_order");
    const placed = await a.mcp.call("place_order", { confirmation_id: preview.data.confirmation_id });
    const id = placed.data.order.id;
    const res = await getOrder(new Request(`${BASE}/api/orders/${id}`, { headers: { authorization: `Bearer ${b.token}` } }), { params: Promise.resolve({ id }) } as any);
    expect(res.status).toBe(404);
    // B cannot spend A's confirmation id either.
    const steal = await b.mcp.call("place_order", { confirmation_id: preview.data.confirmation_id });
    expect(steal.ok).toBe(false);
  });

  it("logout revokes the session on the server", async () => {
    const res = await signup(post("/api/auth/signup", account("logout"), { "x-real-ip": "10.0.4.1" }), {} as any);
    const c = cookieOf(res);
    const before = await (await me(new Request(BASE + "/api/me", { headers: { cookie: c } }), {} as any)).json();
    expect(before.user).toBeTruthy();
    await logout(post("/api/auth/logout", {}, { cookie: c }), {} as any);
    const after = await (await me(new Request(BASE + "/api/me", { headers: { cookie: c } }), {} as any)).json();
    expect(after.user).toBeNull();
  });
});
