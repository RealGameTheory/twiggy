"use client";
import { Fragment, type ReactNode } from "react";

export const rs = (n: number) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data?.error?.code ?? "ERROR", data?.error?.message ?? `Request failed (${res.status})`);
  return data as T;
}

/** The marks printed on every food packet in India: dot-in-square for veg, triangle for non-veg. */
export function Mark({ type }: { type: string }) {
  const kind = type === "nonveg" ? "nonveg" : type === "egg" ? "egg" : "veg";
  const label = kind === "nonveg" ? "Non-vegetarian" : kind === "egg" ? "Contains egg" : "Vegetarian";
  return (
    <span className={`mark ${kind}`} role="img" aria-label={label} title={label}>
      <i />
    </span>
  );
}

export function Heat({ level }: { level: number }) {
  return (
    <span className="heat" title={`Spice ${level} of 5`} aria-label={`Spice ${level} of 5`}>
      {"▲".repeat(level)}
      <b>{"▲".repeat(Math.max(0, 5 - level))}</b>
    </span>
  );
}

/** Only **bold** is rendered. Everything else is shown as plain text, so nothing a model writes can become markup. */
export function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) => (p.startsWith("**") && p.endsWith("**") && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong> : <Fragment key={i}>{p}</Fragment>))}
    </>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
    </label>
  );
}

export const DIETS: { id: string; label: string; mark: string }[] = [
  { id: "veg", label: "Veg", mark: "veg" },
  { id: "jain", label: "Jain", mark: "veg" },
  { id: "eggetarian", label: "Egg", mark: "egg" },
  { id: "nonveg", label: "Non-veg", mark: "nonveg" },
];

export interface Me {
  id: string;
  name: string;
  email: string | null;
  diet: string;
  allergens: string[];
  budget: number | null;
  city: string;
  address_line: string;
}
export interface Meta {
  cities: Record<string, string[]>;
  allergens: string[];
  genie: { engine: "llm" | "planner"; model: string | null };
}
