"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, Rich, type Me } from "./bits";
import { OrderTicket, PreviewSlip, ReconfirmSlip } from "./Slips";
import type { Genie, Msg, TraceLine } from "./useGenie";

function slot() {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date()));
  if (h >= 6 && h < 11) return { name: "Breakfast", ideas: ["idli sambar for two, quick", "a masala dosa under ₹300"] };
  if (h >= 11 && h < 16) return { name: "Lunch", ideas: ["a light lunch under ₹300", "chicken biryani for two"] };
  if (h >= 16 && h < 19) return { name: "Evening", ideas: ["pani puri, and make it fast", "pav bhaji for two"] };
  if (h >= 19 && h < 23) return { name: "Dinner", ideas: ["something spicy under ₹300 in 30 minutes", "kadai paneer, not too spicy"] };
  return { name: "Late night", ideas: ["a quick biryani", "a dessert under ₹200"] };
}

function argText(args: Record<string, unknown>) {
  const parts = Object.entries(args).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join("|") : typeof v === "string" && v.length > 28 ? v.slice(0, 12) + "…" : String(v)}`);
  return parts.length ? `(${parts.join(", ")})` : "()";
}

function Trace({ lines, open }: { lines: TraceLine[]; open: boolean }) {
  if (!lines.length) return null;
  const ms = lines.reduce((s, l) => s + (l.ms ?? 0), 0);
  return (
    <details className="trace" open={open}>
      <summary>
        {lines.length} tool call{lines.length === 1 ? "" : "s"} · {ms} ms
      </summary>
      {lines.map((l) => (
        <div key={l.id} className={`tline ${l.running ? "" : l.ok ? "ok" : "bad"}`}>
          <span className="g">{l.running ? <span className="spin">◴</span> : l.ok ? "✓" : "✕"}</span>
          <span className="what">
            <b>{l.tool}</b>
            <span className="args">{argText(l.args)}</span>
            {l.blocked && <span className="guard">held by Genie</span>}
            {l.summary && <span className="res">{l.summary}</span>}
          </span>
          <span className="ms">{l.ms != null ? `${l.ms} ms` : ""}</span>
        </div>
      ))}
    </details>
  );
}

function GenieMsg({ m, genie, isLast }: { m: Msg; genie: Genie; isLast: boolean }) {
  const live = genie.awaiting === m.id;
  const order = m.card?.kind === "order" ? genie.orders[m.card.data.id] ?? m.card.data : null;
  return (
    <div className={`genie ${m.streaming ? "working" : ""}`}>
      <div className="seal" aria-hidden>
        g
      </div>
      <div className="body">
        <Trace lines={m.trace} open={!!m.streaming || isLast} />
        {m.note && <div className="note">{m.note}</div>}
        {(m.text || m.streaming) && (
          <div className="text">
            <Rich text={m.text} />
            {m.streaming && <span className="caret" aria-hidden />}
          </div>
        )}
        {m.card?.kind === "preview" && <PreviewSlip preview={m.card.data} live={live} onYes={() => genie.send("yes")} onNo={() => genie.send("no")} />}
        {m.card?.kind === "reconfirm" && <ReconfirmSlip data={m.card.data} live={live} onYes={() => genie.send("yes")} onNo={() => genie.send("no")} />}
        {order && <OrderTicket order={order} onCancel={genie.cancel} />}
      </div>
    </div>
  );
}

export default function Chat({ me, genie, usual, onOpenCart }: { me: Me; genie: Genie; usual: string | null; onOpenCart: () => void }) {
  const [draft, setDraft] = useState("");
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const rec = useRef<any>(null);
  const spoken = useRef<string>("");
  const tod = useMemo(slot, []);
  const [weather, setWeather] = useState<{ line: string; ideas: string[] } | null>(null);
  useEffect(() => {
    api("/api/weather").then((r) => setWeather(r.weather)).catch(() => {});
  }, [me.city]);

  useEffect(() => {
    feed.current?.scrollTo({ top: feed.current.scrollHeight });
  }, [genie.messages]);

  // Speech out: read Genie's finished reply aloud when the speaker is on.
  useEffect(() => {
    if (!speak || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const last = [...genie.messages].reverse().find((m) => m.role === "genie");
    if (!last || last.streaming || !last.text || spoken.current === last.id) return;
    spoken.current = last.id;
    const u = new SpeechSynthesisUtterance(last.text.replace(/\*\*/g, "").replace(/₹/g, "rupees "));
    u.lang = "en-IN";
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }, [genie.messages, speak]);

  function submit(text = draft) {
    if (!text.trim() || genie.busy) return;
    setDraft("");
    genie.send(text);
    box.current?.focus();
  }

  // Speech in: the browser's recogniser, tuned to Indian English (it handles Hinglish well).
  function toggleMic() {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return alert("Voice input needs Chrome, Edge or Safari.");
    if (listening) return rec.current?.stop();
    const r = new SR();
    rec.current = r;
    r.lang = "en-IN";
    r.interimResults = true;
    let finalText = "";
    r.onresult = (e: any) => {
      let text = "";
      for (const res of e.results) text += res[0].transcript;
      setDraft(text);
      if (e.results[e.results.length - 1].isFinal) finalText = text;
    };
    r.onend = () => {
      setListening(false);
      if (finalText.trim()) submit(finalText);
    };
    r.onerror = () => setListening(false);
    setListening(true);
    setSpeak(true);
    r.start();
  }

  const empty = genie.ready && genie.messages.length === 0;
  const lastGenie = [...genie.messages].reverse().find((m) => m.role === "genie")?.id;
  const count = genie.cart?.item_count ?? 0;

  return (
    <section className="counter">
      <div className="feed" ref={feed} aria-live="polite">
        <div className="feed-inner">
          {empty && (
            <div className="hello">
              <span className="label">
                {tod.name} · {me.city}
                {weather ? ` · ${weather.line}` : ""}
              </span>
              <h1>
                What are we <em>eating,</em> {me.name.split(" ")[0]}?
              </h1>
              <p>Say it the way you&rsquo;d say it to a friend. I&rsquo;ll find it, check it against your profile, and show you the bill before anything is ordered.</p>
              <div className="tickets">
                {usual && (
                  <button className="ticket" onClick={() => submit("my usual")}>
                    <small>Your usual</small>
                    {usual}
                  </button>
                )}
                {weather?.ideas.slice(0, 1).map((t) => (
                  <button className="ticket" key={`w-${t}`} onClick={() => submit(t)}>
                    <small>For this weather</small>
                    {t}
                  </button>
                ))}
                {tod.ideas.map((t) => (
                  <button className="ticket" key={t} onClick={() => submit(t)}>
                    <small>{tod.name}</small>
                    {t}
                  </button>
                ))}
                <button className="ticket" onClick={() => submit("kuch teekha chahiye, 250 ke andar")}>
                  <small>Hinglish works</small>
                  kuch teekha chahiye, 250 ke andar
                </button>
                <button className="ticket" onClick={() => submit("surprise me")}>
                  <small>Can&rsquo;t decide</small>
                  surprise me
                </button>
              </div>
            </div>
          )}
          {genie.messages.map((m) =>
            m.role === "user" ? (
              <div className="said" key={m.id}>
                <span className="label">you</span>
                <p>
                  <span>{m.text}</span>
                </p>
              </div>
            ) : m.role === "system" ? (
              <div className="sysline" key={m.id}>
                <span>
                  <b>●</b> {m.text}
                </span>
              </div>
            ) : (
              <GenieMsg key={m.id} m={m} genie={genie} isLast={m.id === lastGenie} />
            ),
          )}
        </div>
      </div>

      <div className="composer">
        {genie.awaiting && (
          <div className="quick">
            <span className="label">Waiting for your answer</span>
            <button className="btn hot small" onClick={() => genie.send("yes")}>
              Yes
            </button>
            <button className="btn ghost small" onClick={() => genie.send("no")}>
              No
            </button>
            <button className="btn ghost small" onClick={() => genie.send("make it two")}>
              Make it two
            </button>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <button type="button" className={`mic ${listening ? "live" : ""}`} onClick={toggleMic} aria-label={listening ? "Stop listening" : "Speak your order"} title="Speak your order">
            <svg width="16" height="20" viewBox="0 0 16 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <rect x="5" y="1" width="6" height="11" rx="3" />
              <path d="M1.5 9.5a6.5 6.5 0 0 0 13 0M8 16v3" />
            </svg>
          </button>
          <textarea
            ref={box}
            rows={1}
            value={draft}
            placeholder={listening ? "Listening…" : genie.awaiting ? "yes, no, or what to change" : "something spicy under ₹300…"}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            aria-label="Message Genie"
            maxLength={1000}
          />
          <button className="btn" disabled={genie.busy || !draft.trim()}>
            {genie.busy ? "Working" : "Send ↵"}
          </button>
        </form>
        <div className="hint">
          <button type="button" className="link cartfab" onClick={onOpenCart}>
            Docket ({count})
          </button>
          <button type="button" className="link" onClick={() => setSpeak((s) => !s)} aria-pressed={speak}>
            Read replies aloud: {speak ? "on" : "off"}
          </button>
          {genie.messages.length > 0 && (
            <button type="button" className="link" onClick={genie.reset}>
              New conversation
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
