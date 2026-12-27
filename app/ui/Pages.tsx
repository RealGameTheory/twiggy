"use client";
import { useEffect, useState } from "react";
import { api, Field, type Me, type Meta } from "./bits";
import { ProfileFields, type ProfileDraft } from "./ProfileForm";
import { OrderTicket } from "./Slips";
import type { Genie } from "./useGenie";

export function OrdersPage({ genie }: { genie: Genie }) {
  const [orders, setOrders] = useState<any[] | null>(null);
  useEffect(() => {
    api("/api/orders").then((r) => setOrders(r.orders));
  }, []);
  return (
    <div className="page">
      <span className="label">History</span>
      <h1>
        Every <em>docket</em> so far
      </h1>
      <p className="lede">Orders that are still moving update live. Genie learns your usual from this list.</p>
      {orders == null ? (
        <p className="label">Loading</p>
      ) : orders.length === 0 ? (
        <p className="lede">No orders yet. Go and ask Genie for something.</p>
      ) : (
        <div className="history">
          {orders.map((o) => (
            <OrderTicket key={o.id} order={genie.orders[o.id] ?? o} onCancel={genie.cancel} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ProfilePage({ me, meta, onSaved }: { me: Me; meta: Meta; onSaved: (me: Me) => void }) {
  const parts = me.address_line.split(", ");
  const locality = (meta.cities[me.city] ?? []).find((l) => parts.includes(l)) ?? meta.cities[me.city]?.[0] ?? "";
  const [draft, setDraft] = useState<ProfileDraft>({
    name: me.name,
    city: me.city,
    locality,
    address_line: parts.filter((p) => p !== locality && p !== me.city).join(", "),
    diet: me.diet,
    allergens: me.allergens.filter((a) => meta.allergens.includes(a)),
    budget: me.budget == null ? "" : String(me.budget),
  });
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setState("saving");
    setError("");
    try {
      const res = await api("/api/me", { method: "PUT", body: { ...draft, budget: draft.budget || null } });
      onSaved(res.user);
      setState("saved");
    } catch (err: any) {
      setError(err.message);
      setState("idle");
    }
  }

  return (
    <form className="page" onSubmit={save}>
      <span className="label">Profile</span>
      <h1>
        The rules Genie <em>can&rsquo;t</em> break
      </h1>
      <p className="lede">Your diet and allergies are checked in code every time a dish goes near your cart, whichever assistant is doing the ordering.</p>
      {error && <p className="err">{error}</p>}
      <Field label="Name">
        <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={60} required />
      </Field>
      <ProfileFields meta={meta} value={draft} onChange={(d) => { setDraft(d); setState("idle"); }} />
      <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
        <button className="btn" disabled={state === "saving"}>
          {state === "saving" ? "Saving" : "Save profile"}
        </button>
        {state === "saved" && <span className="okline">✓ saved. New rules apply from the next cart change.</span>}
      </div>
    </form>
  );
}

const TOOLS: [string, string][] = [
  ["search_restaurants", "Open restaurants near you, filtered by cuisine, veg, price, rating, ETA"],
  ["search_dishes", "Dishes that are safe for you, plus what was held back and why"],
  ["get_menu", "One restaurant's full menu with a safe_for_you flag per dish"],
  ["add_to_cart", "Refuses allergens, diet breaks and closed restaurants"],
  ["update_cart_item", "Change a quantity or remove a line"],
  ["view_cart", "Lines, total, ETA, budget status"],
  ["clear_cart", "Empty the cart"],
  ["preview_order", "Final check. Returns a confirmation_id valid for 5 minutes"],
  ["place_order", "Needs that confirmation_id. Asks twice above ₹2,000"],
  ["track_order", "PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED"],
  ["cancel_order", "Until the rider leaves the restaurant"],
  ["get_profile", "Diet, allergies, budget, usuals"],
];

export function ConnectPage() {
  const [token, setToken] = useState<string | null>(null);
  const [count, setCount] = useState(0);
  const [copied, setCopied] = useState("");
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const endpoint = `${origin}/mcp`;
  const shown = token ?? "YOUR_TOKEN";

  useEffect(() => {
    api("/api/tokens").then((r) => setCount(r.tokens.length));
  }, []);

  async function create() {
    const res = await api("/api/tokens", { method: "POST", body: {} });
    setToken(res.token);
    setCount((c) => c + 1);
  }
  async function revoke() {
    await api("/api/tokens", { method: "DELETE" });
    setToken(null);
    setCount(0);
  }
  function copy(label: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(""), 1400);
  }

  const desktop = JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", endpoint, "--header", `Authorization: Bearer ${shown}`] } } }, null, 2);
  const cursor = JSON.stringify({ mcpServers: { twiggy: { url: endpoint, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2);
  const curl = `curl -s -X POST ${origin}/api/eval/token \\\n  -H 'content-type: application/json' \\\n  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;

  return (
    <div className="page">
      <span className="label">MCP</span>
      <h1>
        Order from <em>any</em> assistant
      </h1>
      <p className="lede">Twiggy speaks the Model Context Protocol. Claude, Cursor, or anything else that can talk MCP gets the same tools Genie uses, bound to your account and your rules.</p>

      <div className="sect">
        <h2>1. Your endpoint and token</h2>
        <p>Streamable HTTP, one bearer token per user. The token is shown once; only its hash is stored.</p>
        <div className="code">
          <span className="k">endpoint</span> {endpoint}
          {"\n"}
          <span className="k">token   </span> {token ?? (count ? `${count} active token${count === 1 ? "" : "s"} (hidden)` : "none yet")}
        </div>
        <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
          <button className="btn hot" onClick={create}>
            Create a token
          </button>
          {token && (
            <button className="btn ghost" onClick={() => copy("token", token)}>
              {copied === "token" ? "Copied" : "Copy token"}
            </button>
          )}
          {count > 0 && (
            <button className="btn ghost" onClick={revoke}>
              Revoke all
            </button>
          )}
        </div>
      </div>

      <div className="sect">
        <h2>2. Plug it in</h2>
        <p>
          <b>MCP Inspector:</b> run <span className="mono">npx @modelcontextprotocol/inspector</span>, choose Streamable HTTP, paste the endpoint, and add the header <span className="mono">Authorization: Bearer …</span>
        </p>
        <p style={{ marginBottom: 6 }}>
          <b>Cursor</b> (<span className="mono">.cursor/mcp.json</span>)
        </p>
        <div className="code">{cursor}</div>
        <p style={{ margin: "16px 0 6px" }}>
          <b>Claude Desktop</b> (<span className="mono">claude_desktop_config.json</span>)
        </p>
        <div className="code">{desktop}</div>
      </div>

      <div className="sect">
        <h2>3. Test tokens for automated checks</h2>
        <p>Post a profile and get a fresh user with exactly that diet, those allergies and that budget.</p>
        <div className="code">{curl}</div>
      </div>

      <div className="sect">
        <h2>The tools</h2>
        <p>Typed inputs and outputs on every one. The guardrails sit inside them, so no assistant can talk its way past.</p>
        <div className="toolgrid">
          {TOOLS.map(([n, d]) => (
            <div key={n}>
              <b>{n}</b>
              {d}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
