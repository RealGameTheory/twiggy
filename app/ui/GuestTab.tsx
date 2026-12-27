"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, DIETS, Heat, Mark, rs } from "./bits";

const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

/** The page a friend opens from a shared link. No account: a name, what they eat, and their lines on the tab. */
export default function GuestTab({ code }: { code: string }) {
  const [name, setName] = useState("");
  const [diet, setDiet] = useState("nonveg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const qs = useMemo(() => `?diet=${diet}&allergens=${allergens.join(",")}`, [diet, allergens]);
  const load = useCallback(async () => {
    try {
      setData(await api(`/api/groups/${code}${qs}`));
      setError("");
    } catch (e: any) {
      setError(e.message);
    }
  }, [code, qs]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("twiggy_guest") ?? "{}");
      if (typeof saved.name === "string") setName(saved.name.slice(0, 24));
    } catch {}
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  async function setLine(dish: any, quantity: number) {
    if (!name.trim()) return setNote("Write your name first, so the host knows whose dish this is.");
    setBusy(true);
    setNote("");
    try {
      localStorage.setItem("twiggy_guest", JSON.stringify({ name: name.trim() }));
      setData(await api(`/api/groups/${code}/items`, { body: { name: name.trim(), dish_id: dish.id, quantity, diet, allergens } }));
    } catch (e: any) {
      setNote(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) {
    return (
      <main className="guest">
        <div className="docket">
          <div className="docket-top">
            <div className="w">twiggy</div>
            <div className="meta">Group order</div>
          </div>
          <div className="empty">
            <div className="big">This link doesn&rsquo;t work.</div>
            {error}
          </div>
        </div>
      </main>
    );
  }
  if (!data) return <main className="guest"><p className="label">Fetching the tab…</p></main>;

  const g = data.group;
  const open = g.status === "open";
  const me = name.trim();
  const mine = new Map<string, number>(g.items.filter((i: any) => i.guest === me).map((i: any) => [i.dish_id, i.quantity]));

  return (
    <main className="guest">
      <header className="guest-head">
        <div className="label">Group order · {g.restaurant.city}</div>
        <h1>
          {g.host_name} is ordering from <em>{g.restaurant.name}</em>.
        </h1>
        <p>
          Add what you want. {g.host_name} sees the whole tab, checks the bill and places the order. Nothing is ordered from this page.
        </p>
      </header>

      <div className="guest-grid">
        <section>
          <div className="guest-who">
            <label className="field">
              <span className="label">Your name</span>
              <input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} placeholder="Asha" disabled={!open} />
            </label>
            <div className="label">You eat</div>
            <div className="seg">
              {DIETS.map((d) => (
                <button key={d.id} type="button" className={diet === d.id ? "on" : ""} onClick={() => setDiet(d.id)}>
                  <Mark type={d.mark} /> {d.label}
                </button>
              ))}
            </div>
            <div className="label">Never give you</div>
            <div className="chips">
              {ALLERGENS.map((a) => (
                <button key={a} type="button" className={`tag ${allergens.includes(a) ? "no" : ""}`} aria-pressed={allergens.includes(a)} onClick={() => setAllergens((x) => (x.includes(a) ? x.filter((y) => y !== a) : [...x, a]))}>
                  {a.replace("_", " ")}
                </button>
              ))}
            </div>
          </div>

          {note && <div className="note" role="alert">{note}</div>}
          {!open && <div className="note">This group order is {g.status}. Ask {g.host_name} for a new link.</div>}

          <ul className="lines menu">
            {data.dishes.map((d: any) => {
              const q = mine.get(d.id) ?? 0;
              return (
                <li key={d.id} className={d.safe_for_you ? "" : "held"}>
                  <div className="top">
                    <Mark type={d.veg_type} />
                    <span className="nm">{d.name}</span>
                    <span className="amt">{rs(d.price)}</span>
                  </div>
                  <div className="bot">
                    <Heat level={d.spice_level} />
                    <span>★{d.rating}</span>
                    {d.safe_for_you ? (
                      <span className="qty">
                        <button disabled={busy || !open || q === 0} onClick={() => setLine(d, q - 1)} aria-label={`One less ${d.name}`}>−</button>
                        <span>{q}</span>
                        <button disabled={busy || !open} onClick={() => setLine(d, q + 1)} aria-label={`One more ${d.name}`}>+</button>
                      </span>
                    ) : (
                      <span className="why">held back: {d.blocked_reason?.replace(/; this user eats/, "; you eat").replace(/the user's/, "your")}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <aside className="docket">
          <div className="docket-top">
            <div className="w">twiggy</div>
            <div className="meta">The table&rsquo;s tab</div>
          </div>
          {g.items.length === 0 ? (
            <div className="empty">
              <div className="big">Empty table.</div>
              Be the first to add something.
            </div>
          ) : (
            <>
              {g.people.map((p: string) => (
                <div key={p} className="person">
                  <div className="label">{p}{p === me ? " (you)" : ""}</div>
                  {g.items.filter((i: any) => i.guest === p).map((i: any) => (
                    <div className="row" key={i.dish_id}>
                      <span>{i.quantity} × {i.name}</span>
                      <span>{rs(i.line_total)}</span>
                    </div>
                  ))}
                </div>
              ))}
              <div className="totals">
                <div className="grand">
                  <span>Tab so far</span>
                  <span>{rs(g.total)}</span>
                </div>
              </div>
            </>
          )}
          <div className="barcode" aria-hidden />
          <div className="foot">{g.host_name} places the order</div>
        </aside>
      </div>
    </main>
  );
}
