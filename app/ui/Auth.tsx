"use client";
import { useState } from "react";
import { api, Field, type Me, type Meta } from "./bits";
import { draftFromMeta, ProfileFields, type ProfileDraft } from "./ProfileForm";

export default function Auth({ meta, onIn }: { meta: Meta; onIn: (me: Me) => void }) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFromMeta(meta));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res =
        mode === "login"
          ? await api("/api/auth/login", { body: { email, password } })
          : await api("/api/auth/signup", { body: { email, password, ...draft, budget: draft.budget || null } });
      onIn(res.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  /** One tap for reviewers: a throwaway account with a sensible profile. */
  async function guest() {
    setBusy(true);
    setError("");
    try {
      const id = Math.random().toString(36).slice(2, 10);
      const secret = crypto.getRandomValues(new Uint32Array(3)).join("-");
      const res = await api("/api/auth/signup", {
        body: { email: `guest-${id}@twiggy.test`, password: secret, name: "Guest", city: "Bengaluru", locality: "MG Road", address_line: "", diet: "veg", allergens: ["peanut"], budget: 500 },
      });
      onIn(res.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gate">
      <section className="poster">
        <div className="ring" aria-hidden />
        <div className="word">
          twiggy<em>genie</em>
        </div>
        <div>
          <h1>
            Say it.
            <br />
            It&rsquo;s <em>ordered.</em>
          </h1>
          <p className="pitch">Tell Genie what you feel like, in your own words. It finds the dish, checks it against your diet and allergies, shows you the bill, and waits for your yes.</p>
        </div>
        <div className="said-demo" aria-hidden>
          <div>
            <b>you</b> &nbsp;something spicy under ₹300, here in 30 min, no peanuts
          </div>
          <div>→ search_dishes <span className="y">min_spice 4 · max ₹300 · 30 min</span></div>
          <div>→ add_to_cart <span className="y">Mysore Masala Dosa</span></div>
          <div>→ preview_order <span className="y">₹272 · needs your yes</span></div>
          <div>
            → place_order <span className="r">blocked: you haven&rsquo;t said yes</span>
          </div>
        </div>
      </section>

      <section className="entry">
        <form className="entry-inner" onSubmit={submit}>
          <div className="switch" role="group" aria-label="Sign up or log in">
            <button type="button" aria-pressed={mode === "signup"} onClick={() => setMode("signup")}>
              New here
            </button>
            <button type="button" aria-pressed={mode === "login"} onClick={() => setMode("login")}>
              Log in
            </button>
          </div>
          {error && <p className="err" role="alert">{error}</p>}
          {mode === "signup" && (
            <Field label="Your name">
              <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={60} autoComplete="name" />
            </Field>
          )}
          <div className="two">
            <Field label="Email">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </Field>
            <Field label={mode === "signup" ? "Password (8+ characters)" : "Password"}>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
            </Field>
          </div>
          {mode === "signup" && <ProfileFields meta={meta} value={draft} onChange={setDraft} />}
          <button className="btn hot" disabled={busy} style={{ marginTop: 6 }}>
            {busy ? "One moment" : mode === "signup" ? "Create account" : "Log in"}
          </button>
          <div className="or">or</div>
          <button type="button" className="btn ghost" disabled={busy} onClick={guest}>
            Try it with a guest pass
          </button>
          <p className="label" style={{ marginTop: 10, textTransform: "none", letterSpacing: ".02em" }}>
            Guest pass: a throwaway vegetarian account in Bengaluru with a peanut allergy and a ₹500 budget.
          </p>
        </form>
      </section>
    </div>
  );
}
