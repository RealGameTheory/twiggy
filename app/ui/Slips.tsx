"use client";
import { Mark, rs } from "./bits";

const STOPS: [string, string][] = [
  ["PLACED", "Placed"],
  ["ACCEPTED", "Accepted"],
  ["PREPARING", "Cooking"],
  ["OUT_FOR_DELIVERY", "On the way"],
  ["DELIVERED", "Delivered"],
];

export function OrderTicket({ order, onCancel }: { order: any; onCancel?: (id: string) => void }) {
  const cancelled = order.status === "CANCELLED";
  const idx = STOPS.findIndex(([s]) => s === order.status);
  const done = order.status === "DELIVERED";
  return (
    <div className="slip">
      <div className={`slip-head ${cancelled ? "dead" : "go"}`}>
        <span>Order {order.id}</span>
        <span>{cancelled ? "Cancelled" : done ? "Delivered" : `${order.minutes_remaining} min to go`}</span>
      </div>
      <div className="slip-body">
        <div className="slip-title">{order.restaurant.name}</div>
        <div className="slip-sub">to {order.deliver_to}</div>
        {!cancelled && (
          <div className="route" aria-label={`Status: ${order.status}`}>
            <span className="bar" style={{ width: `${(Math.max(idx, 0) / 4) * 80}%` }} />
            {STOPS.map(([s, label], i) => (
              <div key={s} className={`stop ${i < idx || done ? "done" : i === idx ? "now" : ""}`}>
                <i />
                {label}
              </div>
            ))}
          </div>
        )}
        <ul className="rows">
          {order.items.map((i: any) => (
            <li key={i.dish_id}>
              <Mark type={i.veg_type} />
              <span className="n">
                {i.quantity} × {i.name}
              </span>
              <span className="dots" />
              <span>{rs(i.line_total)}</span>
            </li>
          ))}
          <li className="sum">
            <span className="n">Paid</span>
            <span className="dots" />
            <span>{rs(order.total)}</span>
          </li>
        </ul>
        <div className="slip-actions" style={{ alignItems: "center" }}>
          {cancelled && <span className="stamp grey">Cancelled</span>}
          {done && <span className="stamp green">Delivered</span>}
          {order.cancellable && onCancel && (
            <button className="btn ghost small" onClick={() => onCancel(order.id)}>
              Cancel order
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function PreviewSlip({ preview, live, onYes, onNo }: { preview: any; live: boolean; onYes: () => void; onNo: () => void }) {
  const c = preview.cart;
  return (
    <div className="slip">
      <div className="slip-head warn">
        <span>Preview</span>
        <span>Nothing ordered yet</span>
      </div>
      <div className="slip-body">
        <div className="slip-title">{c.restaurant?.name}</div>
        <div className="slip-sub">
          about {c.eta_minutes} min · to {preview.deliver_to}
        </div>
        <ul className="rows">
          {c.items.map((i: any) => (
            <li key={i.dish_id}>
              <Mark type={i.veg_type} />
              <span className="n">
                {i.quantity} × {i.name}
              </span>
              <span className="dots" />
              <span>{rs(i.line_total)}</span>
            </li>
          ))}
          <li className="sum">
            <span className="n">To pay</span>
            <span className="dots" />
            <span>{rs(c.total)}</span>
          </li>
        </ul>
        {preview.requires_second_confirmation && <div className="note">Large order: I&rsquo;ll ask you to confirm twice.</div>}
        {live ? (
          <div className="slip-actions">
            <button className="btn hot" onClick={onYes}>
              Yes, place it
            </button>
            <button className="btn ghost" onClick={onNo}>
              Not yet
            </button>
          </div>
        ) : (
          <div className="slip-sub" style={{ marginTop: 10 }}>This preview is closed.</div>
        )}
      </div>
    </div>
  );
}

export function ReconfirmSlip({ data, live, onYes, onNo }: { data: any; live: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="slip">
      <div className="slip-head warn">
        <span>Second check</span>
        <span>Still not ordered</span>
      </div>
      <div className="slip-body">
        <div className="slip-title">Confirm {rs(data.total)} once more</div>
        <div className="note">{data.reasons.join(" ").replace(/the user's/g, "your")}</div>
        {live && (
          <div className="slip-actions">
            <button className="btn hot" onClick={onYes}>
              Yes, I&rsquo;m sure
            </button>
            <button className="btn ghost" onClick={onNo}>
              No, hold it
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
