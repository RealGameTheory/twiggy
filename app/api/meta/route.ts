import { json, route } from "@/lib/http";
import { CITIES } from "@/lib/geo";
import { KNOWN_ALLERGENS } from "@/lib/guardrails";
import { llmConfig } from "@/lib/genie/llm";

export const GET = route(async () => {
  const llm = llmConfig();
  return json({
    cities: Object.fromEntries(Object.entries(CITIES).map(([name, c]) => [name, c.localities.map((l) => l.name)])),
    allergens: KNOWN_ALLERGENS,
    genie: { engine: llm ? "llm" : "planner", model: llm?.model ?? null },
  });
});
