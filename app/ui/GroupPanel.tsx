"use client";
import { useCallback, useEffect, useState } from "react";
import { api, rs } from "./bits";

/** Host side of a group order: start a tab for the cart's restaurant, share the link, pull the table's lines into the cart. */
export default function GroupPanel({ restaurant, onMerged }: { restaurant: { id: string; name: string } | null; onMerged: (cart: any, summary: string) => void }) {
  const [group, setGroup] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setGroup((await api("/api/groups")).group);
    } catch {}
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!group) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [group, load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg("");
    try {
      await fn();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };
  const link = group && typeof window !== "undefined" ? `${window.location.origin}/g/${group.code}` : "";

  if (!group) {
    return (
      <div className="group">
        <div className="label">Ordering for a table?</div>
        <p>Friends add their own dishes from a link. You check the bill and say yes.</p>
        <button className="btn ghost small" disabled={busy || !restaurant} onClick={() => run(async () => setGroup((await api("/api/groups", { body: { restaurant_id: restaurant!.id } })).group))}>
          {restaurant ? `Start a group order at ${restaurant.name}` : "Add one dish first to pick the restaurant"}
        </button>
        {msg && <div className="note" role="alert">{msg}</div>}
      </div>
    );
  }
  return (
    <div className="group">
      <div className="label">Group order · {group.restaurant.name}</div>
      <div className="share">
        <input readOnly value={link} aria-label="Link to share" onFocus={(e) => e.currentTarget.select()} />
        <button
          className="btn small"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(link);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {}
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {group.items.length === 0 ? (
        <p>Nobody has added anything yet. This list refreshes by itself.</p>
      ) : (
        <>
          {group.people.map((p: string) => (
            <div key={p} className="person">
              <div className="label">{p}</div>
              {group.items.filter((i: any) => i.guest === p).map((i: any) => (
                <div className="row" key={i.dish_id}>
                  <span>{i.quantity} × {i.name}</span>
                  <span>{rs(i.line_total)}</span>
                </div>
              ))}
            </div>
          ))}
          <div className="row total">
            <span>Table total</span>
            <span>{rs(group.total)}</span>
          </div>
        </>
      )}
      <div className="acts">
        <button
          className="btn hot small"
          disabled={busy || group.items.length === 0}
          onClick={() =>
            run(async () => {
              const res = await api(`/api/groups/${group.code}/merge`, { method: "POST", body: {} });
              const held = res.skipped.length ? ` Held back by your own diet and allergy rules: ${res.skipped.map((s: any) => `${s.name} (${s.guests.join(", ")})`).join("; ")}.` : "";
              setGroup(null);
              onMerged(res.cart, `Brought in the table's order from ${res.people.join(", ")}.${held}`);
            })
          }
        >
          Bring it into my cart
        </button>
        <button className="btn ghost small" disabled={busy} onClick={() => run(async () => { await api(`/api/groups/${group.code}`, { method: "DELETE" }); setGroup(null); })}>
          Close the link
        </button>
      </div>
      {msg && <div className="note" role="alert">{msg}</div>}
    </div>
  );
}
