"use client";
import { useEffect, useState } from "react";
import Auth from "./Auth";
import { api, type Me, type Meta } from "./bits";
import Chat from "./Chat";
import Docket from "./Docket";
import { ConnectPage, OrdersPage, ProfilePage } from "./Pages";
import { useGenie } from "./useGenie";

type View = "order" | "history" | "profile" | "mcp";
const TABS: [View, string][] = [
  ["order", "Order"],
  ["history", "History"],
  ["profile", "Profile"],
  ["mcp", "MCP"],
];

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [usual, setUsual] = useState<string | null>(null);
  const [view, setView] = useState<View>("order");
  const [cartOpen, setCartOpen] = useState(false);
  const genie = useGenie(!!me);

  useEffect(() => {
    api("/api/meta").then(setMeta);
    api("/api/me").then((r) => {
      setMe(r.user);
      setUsual(r.usuals?.[0] ? `${r.usuals[0].name} from ${r.usuals[0].restaurant_name}` : null);
    });
  }, []);

  if (me === undefined || !meta) {
    return (
      <div className="frame" style={{ placeItems: "center", display: "grid" }}>
        <span className="label">Warming the tawa…</span>
      </div>
    );
  }
  if (!me) return <Auth meta={meta} onIn={setMe} />;

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: {} });
    window.location.reload();
  }

  return (
    <div className="frame">
      <header className="mast">
        <div className="word">
          twiggy<em>genie</em>
        </div>
        <nav className="tabs" aria-label="Sections">
          {TABS.map(([id, label]) => (
            <button key={id} className="tab" aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>
              {label}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        <span className="engine" title="What is driving Genie's replies right now">
          brain: <b>{meta.genie.engine === "llm" ? meta.genie.model : "built-in planner"}</b>
        </span>
        <div className="who">
          <span className="where">{me.address_line}</span>
          <button className="link" onClick={logout}>
            Log out
          </button>
        </div>
      </header>

      {view === "order" ? (
        <main className="stage">
          <Chat me={me} genie={genie} usual={usual} onOpenCart={() => setCartOpen(true)} />
          <Docket me={me} genie={genie} open={cartOpen} onClose={() => setCartOpen(false)} />
        </main>
      ) : (
        <main className="stage solo">
          {view === "history" && <OrdersPage genie={genie} />}
          {view === "profile" && <ProfilePage me={me} meta={meta} onSaved={setMe} />}
          {view === "mcp" && <ConnectPage />}
        </main>
      )}
    </div>
  );
}
