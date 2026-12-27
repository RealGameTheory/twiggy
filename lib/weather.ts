import { CITIES } from "./geo";

/**
 * Weather-based suggestions (bonus). Open-Meteo needs no key. Only the city
 * centre's coordinates are sent, never the user's address. Cached per city for
 * 15 minutes; any failure simply means no weather suggestion.
 */
export interface Weather {
  city: string;
  temperature_c: number;
  raining: boolean;
  mood: "rain" | "hot" | "cold" | "pleasant";
  line: string;
  ideas: string[];
}

const cache = new Map<string, { at: number; value: Weather | null }>();
const TTL = 15 * 60_000;

export function moodFor(temperature: number, precipitationMm: number, code: number): Weather["mood"] {
  const wet = precipitationMm > 0.1 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;
  if (wet) return "rain";
  if (temperature >= 32) return "hot";
  if (temperature <= 18) return "cold";
  return "pleasant";
}

const COPY: Record<Weather["mood"], { line: (c: string, t: number) => string; ideas: string[] }> = {
  rain: { line: (c, t) => `Raining in ${c}, ${t}°C. Something hot and fried?`, ideas: ["pav bhaji, and make it fast", "something spicy under ₹300"] },
  hot: { line: (c, t) => `${t}°C in ${c}. Keep it light.`, ideas: ["something light under ₹300", "a dessert under ₹200"] },
  cold: { line: (c, t) => `Only ${t}°C in ${c}. Something warm and spicy?`, ideas: ["something spicy under ₹300", "a biryani"] },
  pleasant: { line: (c, t) => `${t}°C and clear in ${c}.`, ideas: [] },
};

export async function weatherFor(city: string): Promise<Weather | null> {
  const c = CITIES[city];
  if (!c) return null;
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  let value: Weather | null = null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${c.lat.toFixed(2)}&longitude=${c.lng.toFixed(2)}&current=temperature_2m,precipitation,weather_code`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const cur = (await res.json())?.current;
      const t = Number(cur?.temperature_2m);
      if (Number.isFinite(t)) {
        const mood = moodFor(t, Number(cur?.precipitation ?? 0), Number(cur?.weather_code ?? 0));
        value = { city, temperature_c: Math.round(t), raining: mood === "rain", mood, line: COPY[mood].line(city, Math.round(t)), ideas: COPY[mood].ideas };
      }
    }
  } catch {
    /* offline or slow: no suggestion */
  }
  cache.set(city, { at: Date.now(), value });
  return value;
}
