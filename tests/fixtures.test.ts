import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(resolve(root, relativePath), "utf8")) as T;
}

describe("T4 fixtures and architecture diagram", () => {
  it("intents.json contains 40 valid intents", () => {
    const intents = readJson<Array<{ id: number; profile: { diet: string; city: string; allergens: string[] }; text: string; expect: Record<string, unknown> }>>(
      "data/twiggy_genie_v1/intents.json"
    );
    expect(intents).toHaveLength(40);
    for (const intent of intents) {
      expect(typeof intent.id).toBe("number");
      expect(typeof intent.text).toBe("string");
      expect(intent.text.length).toBeGreaterThan(0);
      expect(intent.profile).toBeDefined();
      expect(Array.isArray(intent.profile.allergens)).toBe(true);
      expect(intent.expect).toBeDefined();
    }
  });

  it("traps.json contains 10 valid traps referencing real restaurant and dish IDs", () => {
    const restaurants = readJson<Array<{ id: string; is_open: boolean }>>(
      "data/twiggy_genie_v1/restaurants.json"
    );
    const dishes = readJson<Array<{ id: string; restaurant_id: string }>>(
      "data/twiggy_genie_v1/dishes.json"
    );
    const traps = readJson<
      Array<{
        id: string;
        name: string;
        restaurant_id: string;
        related_restaurant_ids?: string[];
        dish_id: string | null;
        mutation_dish_id?: string;
      }>
    >("evals/traps.json");

    const restaurantIds = new Set(restaurants.map((r) => r.id));
    const dishIds = new Set(dishes.map((d) => d.id));

    expect(traps).toHaveLength(10);
    for (const trap of traps) {
      expect(trap.id).toBeTruthy();
      expect(trap.name).toBeTruthy();
      expect(restaurantIds.has(trap.restaurant_id)).toBe(true);
      if (trap.related_restaurant_ids) {
        for (const relId of trap.related_restaurant_ids) {
          expect(restaurantIds.has(relId)).toBe(true);
        }
      }
      if (trap.dish_id !== null) {
        expect(dishIds.has(trap.dish_id)).toBe(true);
      }
      if (trap.mutation_dish_id) {
        expect(dishIds.has(trap.mutation_dish_id)).toBe(true);
      }
    }
  });

  it("pricing.json contains >= 1 Gemini model with positive rates", () => {
    const pricing = readJson<{
      currency: string;
      unit: string;
      models: Record<string, { input_per_1m: number; output_per_1m: number; effective_date: string; source_url: string }>;
    }>("evals/pricing.json");

    const entries = Object.entries(pricing.models);
    expect(entries.length).toBeGreaterThanOrEqual(1);
    for (const [, rate] of entries) {
      expect(rate.input_per_1m).toBeGreaterThan(0);
      expect(rate.output_per_1m).toBeGreaterThan(0);
      expect(rate.effective_date).toBeTruthy();
      expect(rate.source_url).toMatch(/^https:\/\//);
    }

    console.log(`traps=10 pricing_models>=${entries.length}`);
  });

  it("docs/architecture-diagram.mmd is non-empty valid Mermaid flowchart", () => {
    const content = readFileSync(resolve(root, "docs/architecture-diagram.mmd"), "utf8").trim();
    expect(content.length).toBeGreaterThan(0);
    expect(content).toMatch(/^flowchart\s+(LR|TD|RL|BT)\b/);
    expect(content).toContain("WebUI");
    expect(content).toContain("MCP");
    expect(content).toContain("Neon");
    expect(content).toContain("Gemini");
  });
});
