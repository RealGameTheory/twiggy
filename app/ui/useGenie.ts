"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./bits";

export interface TraceLine {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  running: boolean;
  ok?: boolean;
  blocked?: boolean;
  summary?: string;
  ms?: number;
}
export interface Msg {
  id: string;
  role: "user" | "genie" | "system";
  text: string;
  trace: TraceLine[];
  card?: { kind: "preview" | "reconfirm" | "order"; data: any };
  streaming?: boolean;
  engine?: string;
  note?: string;
}

let seq = 0;
const uid = () => `m${Date.now().toString(36)}${++seq}`;
const ACTIVE = new Set(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);
const STATUS_LINE: Record<string, string> = {
  ACCEPTED: "the restaurant accepted it",
  PREPARING: "your food is being cooked",
  OUT_FOR_DELIVERY: "the rider is on the way",
  DELIVERED: "delivered. Enjoy!",
  CANCELLED: "cancelled",
};

export function useGenie(enabled: boolean) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [cart, setCart] = useState<any>(null);
  const [orders, setOrders] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  /** The cart was edited by hand after the last preview, so that preview no longer counts. */
  const [stale, setStale] = useState(false);
  const streams = useRef<Map<string, EventSource>>(new Map());
  const lastStatus = useRef<Map<string, string>>(new Map());

  const track = useCallback((order: any) => {
    setOrders((o) => ({ ...o, [order.id]: order }));
    lastStatus.current.set(order.id, lastStatus.current.get(order.id) ?? order.status);
    if (!ACTIVE.has(order.status) || streams.current.has(order.id)) return;
    // Live tracking: the server pushes each lifecycle change over SSE and it lands in the chat.
    const es = new EventSource(`/api/orders/${order.id}/stream`);
    streams.current.set(order.id, es);
    es.addEventListener("status", (ev) => {
      const next = JSON.parse((ev as MessageEvent).data);
      setOrders((o) => ({ ...o, [next.id]: next }));
      if (lastStatus.current.get(next.id) !== next.status) {
        lastStatus.current.set(next.id, next.status);
        setMessages((m) => [...m, { id: uid(), role: "system", text: `${next.id} · ${STATUS_LINE[next.status] ?? next.status}`, trace: [] }]);
      }
    });
    es.addEventListener("end", () => {
      es.close();
      streams.current.delete(order.id);
    });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let dead = false;
    (async () => {
      try {
        const [chat, hist] = await Promise.all([api("/api/chat"), api("/api/orders")]);
        if (dead) return;
        const fresh: Record<string, any> = Object.fromEntries(hist.orders.map((o: any) => [o.id, o]));
        setMessages(
          chat.transcript.map((t: any, i: number) => ({
            id: `h${i}`,
            role: t.role,
            text: t.text,
            trace: (t.trace ?? []).map((x: any, j: number) => ({ id: `h${i}_${j}`, tool: x.tool, args: x.args, running: false, ok: x.ok, blocked: x.blocked, summary: x.summary, ms: x.ms })),
            card: t.card,
            engine: t.engine,
          })),
        );
        setCart(chat.cart);
        setOrders(fresh);
        for (const o of hist.orders) if (ACTIVE.has(o.status)) track(o);
      } finally {
        if (!dead) setReady(true);
      }
    })();
    const open = streams.current;
    return () => {
      dead = true;
      for (const es of open.values()) es.close();
      open.clear();
    };
  }, [enabled, track]);

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || busy) return;
      setBusy(true);
      setStale(false);
      const gid = uid();
      setMessages((m) => [...m, { id: uid(), role: "user", text, trace: [] }, { id: gid, role: "genie", text: "", trace: [], streaming: true }]);
      const patch = (fn: (m: Msg) => Msg) => setMessages((all) => all.map((m) => (m.id === gid ? fn(m) : m)));

      const handle = (e: any) => {
        switch (e.type) {
          case "text":
            return patch((m) => ({ ...m, text: m.text + e.delta }));
          case "status":
            return patch((m) => ({ ...m, note: e.text }));
          case "tool_start":
            return patch((m) => ({ ...m, trace: [...m.trace, { id: e.id, tool: e.name, args: e.args, running: true }] }));
          case "tool_end":
            return patch((m) => ({ ...m, trace: m.trace.map((t) => (t.id === e.id ? { ...t, running: false, ok: e.ok, blocked: e.blocked, summary: e.summary, ms: e.ms } : t)) }));
          case "cart":
            return setCart(e.cart);
          case "preview":
            return patch((m) => ({ ...m, card: { kind: "preview", data: e.preview } }));
          case "reconfirm":
            return patch((m) => ({ ...m, card: { kind: "reconfirm", data: e.reconfirmation } }));
          case "order":
            track(e.order);
            return patch((m) => ({ ...m, card: { kind: "order", data: e.order } }));
          case "done":
            return patch((m) => ({ ...m, streaming: false, engine: e.metrics.engine }));
          case "error":
            return patch((m) => ({ ...m, streaming: false, text: m.text || e.message }));
        }
      };

      try {
        const res = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: text }) });
        if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error?.message ?? "Genie is unreachable.");
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let cut: number;
          while ((cut = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            if (block.startsWith("data: ")) handle(JSON.parse(block.slice(6)));
          }
        }
      } catch (err: any) {
        patch((m) => ({ ...m, text: m.text || `${err.message} Nothing was ordered.` }));
      } finally {
        patch((m) => ({ ...m, streaming: false }));
        setBusy(false);
      }
    },
    [busy, track],
  );

  const setQuantity = useCallback(async (dishId: string, quantity: number) => {
    const res = await api(`/api/cart/items/${dishId}`, { method: quantity > 0 ? "PATCH" : "DELETE", body: quantity > 0 ? { quantity } : undefined });
    setCart(res.cart);
    setStale(true);
  }, []);

  /** A cart change made outside the chat (a group order pulled in): show it and require a fresh preview. */
  const applyCart = useCallback((next: any, note: string) => {
    setCart(next);
    setStale(true);
    setMessages((m) => [...m, { id: uid(), role: "system", text: note, trace: [] }]);
  }, []);

  const cancel = useCallback(async (orderId: string) => {
    try {
      const res = await api(`/api/orders/${orderId}/cancel`, { method: "POST", body: {} });
      lastStatus.current.set(orderId, "CANCELLED");
      streams.current.get(orderId)?.close();
      streams.current.delete(orderId);
      setOrders((o) => ({ ...o, [orderId]: res.order }));
      setMessages((m) => [...m, { id: uid(), role: "system", text: `${orderId} · cancelled`, trace: [] }]);
    } catch (err: any) {
      setMessages((m) => [...m, { id: uid(), role: "system", text: err.message, trace: [] }]);
    }
  }, []);

  const reset = useCallback(async () => {
    await api("/api/chat", { method: "DELETE" });
    setMessages([]);
    setStale(false);
  }, []);

  // A preview is "live" only while it is the last thing Genie said and the cart has not been touched since.
  const last = [...messages].reverse().find((m) => m.role !== "system");
  const awaiting = !busy && !stale && last?.role === "genie" && (last.card?.kind === "preview" || last.card?.kind === "reconfirm") ? last.id : null;

  return { messages, cart, orders, busy, ready, stale, awaiting, send, setQuantity, applyCart, cancel, reset };
}

export type Genie = ReturnType<typeof useGenie>;
