"use client";
import { DIETS, Field, Mark, type Meta } from "./bits";

export interface ProfileDraft {
  name: string;
  city: string;
  locality: string;
  address_line: string;
  diet: string;
  allergens: string[];
  budget: string;
}

export function ProfileFields({ meta, value, onChange }: { meta: Meta; value: ProfileDraft; onChange: (v: ProfileDraft) => void }) {
  const set = (patch: Partial<ProfileDraft>) => onChange({ ...value, ...patch });
  const localities = meta.cities[value.city] ?? [];
  return (
    <>
      <div className="two">
        <Field label="City">
          <select value={value.city} onChange={(e) => set({ city: e.target.value, locality: meta.cities[e.target.value]?.[0] ?? "" })}>
            {Object.keys(meta.cities).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Area">
          <select value={value.locality} onChange={(e) => set({ locality: e.target.value })}>
            {localities.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Flat, building, street">
        <input value={value.address_line} onChange={(e) => set({ address_line: e.target.value })} placeholder="12, Rose Villa, 4th Cross" maxLength={120} />
      </Field>
      <div className="field">
        <span className="label">I eat</span>
        <div className="seg" role="group" aria-label="Diet">
          {DIETS.map((d) => (
            <button type="button" key={d.id} aria-pressed={value.diet === d.id} onClick={() => set({ diet: d.id })}>
              <Mark type={d.mark} /> {d.label}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="label">Never give me (allergies)</span>
        <div className="tiles" role="group" aria-label="Allergies">
          {meta.allergens.map((a) => {
            const on = value.allergens.includes(a);
            return (
              <button type="button" className="tile" key={a} aria-pressed={on} onClick={() => set({ allergens: on ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] })}>
                {a.replace("_", " ")}
              </button>
            );
          })}
        </div>
      </div>
      <Field label="Usual budget per order (₹, optional)">
        <input inputMode="numeric" value={value.budget} onChange={(e) => set({ budget: e.target.value.replace(/[^\d]/g, "").slice(0, 6) })} placeholder="500" />
      </Field>
    </>
  );
}

export function draftFromMeta(meta: Meta): ProfileDraft {
  const city = Object.keys(meta.cities)[0] ?? "Bengaluru";
  return { name: "", city, locality: meta.cities[city]?.[0] ?? "", address_line: "", diet: "veg", allergens: [], budget: "500" };
}
