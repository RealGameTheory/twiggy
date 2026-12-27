import { json, route } from "@/lib/http";
import { requireUser } from "@/lib/users";
import { weatherFor } from "@/lib/weather";

/** Current weather in the signed-in user's city, with dish ideas that suit it. null when the lookup fails. */
export const GET = route(async (req) => json({ weather: await weatherFor((await requireUser(req)).city) }));
