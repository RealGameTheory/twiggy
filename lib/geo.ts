/** Cities Twiggy delivers in, a centre point for each, and a few pickable localities. */
export interface Locality {
  name: string;
  lat: number;
  lng: number;
}

export const CITIES: Record<string, { lat: number; lng: number; localities: Locality[] }> = {
  Bengaluru: {
    lat: 12.9716, lng: 77.5946,
    localities: [
      { name: "MG Road", lat: 12.9756, lng: 77.6066 },
      { name: "Indiranagar", lat: 12.9719, lng: 77.6412 },
      { name: "Jayanagar", lat: 12.9299, lng: 77.5826 },
      { name: "Malleshwaram", lat: 13.0031, lng: 77.5643 },
      { name: "Hebbal", lat: 13.0358, lng: 77.597 },
    ],
  },
  Mumbai: {
    lat: 19.076, lng: 72.8777,
    localities: [
      { name: "Bandra West", lat: 19.0596, lng: 72.8295 },
      { name: "Dadar", lat: 19.0178, lng: 72.8478 },
      { name: "Andheri East", lat: 19.1136, lng: 72.8697 },
      { name: "Chembur", lat: 19.0522, lng: 72.9005 },
      { name: "Ghatkopar", lat: 19.0856, lng: 72.9081 },
    ],
  },
  Delhi: {
    lat: 28.6139, lng: 77.209,
    localities: [
      { name: "Connaught Place", lat: 28.6315, lng: 77.2167 },
      { name: "Karol Bagh", lat: 28.6519, lng: 77.1909 },
      { name: "Lajpat Nagar", lat: 28.5677, lng: 77.2433 },
      { name: "Rajouri Garden", lat: 28.6415, lng: 77.1209 },
      { name: "Mayur Vihar", lat: 28.6048, lng: 77.2941 },
    ],
  },
  Hyderabad: {
    lat: 17.385, lng: 78.4867,
    localities: [
      { name: "Banjara Hills", lat: 17.4126, lng: 78.4482 },
      { name: "Secunderabad", lat: 17.4399, lng: 78.4983 },
      { name: "Charminar", lat: 17.3616, lng: 78.4747 },
      { name: "Ameerpet", lat: 17.4375, lng: 78.4483 },
      { name: "Uppal", lat: 17.4018, lng: 78.5602 },
    ],
  },
  Chennai: {
    lat: 13.0827, lng: 80.2707,
    localities: [
      { name: "T. Nagar", lat: 13.0418, lng: 80.2341 },
      { name: "Adyar", lat: 13.0012, lng: 80.2565 },
      { name: "Anna Nagar", lat: 13.085, lng: 80.2101 },
      { name: "Mylapore", lat: 13.0368, lng: 80.2676 },
      { name: "Royapuram", lat: 13.1137, lng: 80.2954 },
    ],
  },
  Pune: {
    lat: 18.5204, lng: 73.8567,
    localities: [
      { name: "Shivajinagar", lat: 18.5308, lng: 73.8475 },
      { name: "Koregaon Park", lat: 18.5362, lng: 73.894 },
      { name: "Kothrud", lat: 18.5074, lng: 73.8077 },
      { name: "Hadapsar", lat: 18.5089, lng: 73.926 },
      { name: "Aundh", lat: 18.5602, lng: 73.8031 },
    ],
  },
};

const ALIASES: Record<string, string> = {
  bangalore: "Bengaluru", bengaluru: "Bengaluru", blr: "Bengaluru",
  mumbai: "Mumbai", bombay: "Mumbai",
  delhi: "Delhi", "new delhi": "Delhi", ncr: "Delhi",
  hyderabad: "Hyderabad", hyd: "Hyderabad",
  chennai: "Chennai", madras: "Chennai",
  pune: "Pune", poona: "Pune",
};

export function normalizeCity(input: unknown): string | null {
  if (typeof input !== "string") return null;
  return ALIASES[input.trim().toLowerCase()] ?? null;
}

export function haversineKm(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Roads are not straight lines: 1.3x detour factor at an average 25 km/h city speed. */
export const ROAD_FACTOR = 1.3;
export const RIDER_KMPH = 25;

export function travelMinutes(distanceKm: number) {
  return Math.max(1, Math.ceil(((distanceKm * ROAD_FACTOR) / RIDER_KMPH) * 60));
}
