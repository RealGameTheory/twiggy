"use client";
import { Heat, Mark, rs, type Me } from "./bits";
import GroupPanel from "./GroupPanel";
import type { Genie } from "./useGenie";

export default function Docket({ me, genie, open, onClose }: { me: Me; genie: Genie; open: boolean; onClose: () => void }) {
  const cart = genie.cart;
  const has = !!cart?.items?.length;
  const pct = me.budget && has ? Math.min(100, Math.round((cart.total / me.budget) * 100)) : 0;
  const active = Object.values(genie.orders).filter((o: any) => ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"].includes(o.status)) as any[];

  return (
    <aside className={`side ${open ? "open" : ""}`} aria-label="Your docket">
      <button className="btn ghost small closer" onClick={onClose}>
        Close
      </button>
      <div className="docket">
        <div className="docket-top">
          <div className="w">twiggy</div>
          <div className="meta">Docket · {me.city}</div>
        </div>

        {!has ? (
          <div className="empty">
            <div className="big">Nothing on the pass yet.</div>
            Whatever Genie lines up for you prints here, with the total, before you say yes.
          </div>
        ) : (
          <>
            <h3>{cart.restaurant.name}</h3>
            <div className="sub">
              {cart.restaurant.cuisine} · ★{cart.restaurant.rating} · {cart.restaurant.distance_km} km · about {cart.eta_minutes} min
            </div>
            <ul className="lines">
              {cart.items.map((i: any) => (
                <li key={i.dish_id}>
                  <div className="top">
                    <Mark type={i.veg_type} />
                    <span className="nm">{i.name}</span>
                    <span className="amt">{rs(i.line_total)}</span>
                  </div>
                  <div className="bot">
                    <span className="qty">
                      <button onClick={() => genie.setQuantity(i.dish_id, i.quantity - 1)} disabled={genie.busy} aria-label={`One less ${i.name}`}>
                        −
                      </button>
                      <span>{i.quantity}</span>
                      <button onClick={() => genie.setQuantity(i.dish_id, i.quantity + 1)} disabled={genie.busy} aria-label={`One more ${i.name}`}>
                        +
                      </button>
                    </span>
                    <span>{rs(i.unit_price)} each</span>
                    <Heat level={i.spice_level} />
                  </div>
                </li>
              ))}
            </ul>
            <div className="totals">
              <div>
                <span>Food</span>
                <span>{rs(cart.subtotal)}</span>
              </div>
              <div>
                <span>Delivery</span>
                <span>free</span>
              </div>
              <div className="grand">
                <span>To pay</span>
                <span>{rs(cart.total)}</span>
              </div>
            </div>
            {me.budget != null && (
              <div className={`meter ${cart.over_budget ? "over" : ""}`}>
                <div className="track">
                  <div className="fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="cap">
                  <span>{cart.over_budget ? `${rs(cart.total - me.budget)} over budget` : `${rs(me.budget - cart.total)} under budget`}</span>
                  <span>budget {rs(me.budget)}</span>
                </div>
              </div>
            )}
            {cart.high_value && <div className="note">Above ₹2,000: you&rsquo;ll be asked to confirm twice.</div>}
            <div className="stampwrap">
              {genie.awaiting ? (
                <span className="stamp" key="await">
                  Awaiting your yes
                </span>
              ) : (
                <button className="btn ghost small" disabled={genie.busy} onClick={() => genie.send("checkout")}>
                  {genie.stale ? "Cart changed · get a new preview" : "Get the final preview"}
                </button>
              )}
            </div>
          </>
        )}
        {!has && active.length > 0 && (
          <div className="stampwrap">
            <span className="stamp green">On its way</span>
          </div>
        )}
        <div className="barcode" aria-hidden />
        <div className="foot">no yes · no order</div>
      </div>

      <GroupPanel restaurant={has ? cart.restaurant : null} onMerged={genie.applyCart} />

      <div className="profile-chip">
        <div>
          <b>{me.name}</b> · delivering to {me.address_line}
        </div>
        <div style={{ marginTop: 6 }}>
          <span className="tag">{me.diet === "nonveg" ? "non-veg" : me.diet}</span>
          {me.allergens.map((a) => (
            <span className="tag no" key={a} title={`Never: ${a}`}>
              {a.replace("_", " ")}
            </span>
          ))}
          {me.budget != null && <span className="tag">{rs(me.budget)} / order</span>}
        </div>
        <div style={{ marginTop: 4 }}>These rules are enforced by the server on every cart change, not by the chatbot&rsquo;s good behaviour.</div>
      </div>
    </aside>
  );
}
