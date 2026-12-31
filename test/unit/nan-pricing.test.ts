import { describe, it, expect } from "vitest";
import {
  calculateRequestCost,
  getModelPricing,
} from "../../src/token-cost-calculations";
import { modelPricesData } from "../../src/data/model-prices";

// https://github.com/augmentedmind/llm-cost-utils/issues/10: costs came out as
// NaN for models that LiteLLM lists without a flat price per token.
const M = 1_000_000;

describe("models without a flat price per token", () => {
  it("uses the band the prompt's length falls in", () => {
    const short = calculateRequestCost("dashscope/qwen-flash", 1000, 500);
    expect(short.actualCost.inputCost).toBeCloseTo((1000 * 0.05) / M, 12);
    expect(short.actualCost.outputCost).toBeCloseTo((500 * 0.4) / M, 12);

    const long = calculateRequestCost("dashscope/qwen-flash", 256_001, 500);
    expect(long.actualCost.inputCost).toBeCloseTo((256_001 * 0.25) / M, 12);
    expect(long.actualCost.outputCost).toBeCloseTo((500 * 2) / M, 12);
  });

  it("counts cached tokens towards the band, and never bills them at zero", () => {
    const r = calculateRequestCost("dashscope/qwen-flash", 1000, 0, 256_000);
    expect(r.actualCost.inputCost).toBeCloseTo((1000 * 0.25) / M, 12);
    expect(r.actualCost.cacheReadCost).toBeCloseTo((256_000 * 0.25) / M, 12);
  });

  it("bills a prompt longer than the last band at the last band's rates", () => {
    const r = calculateRequestCost("dashscope/qwen-flash", 2_000_000, 0);
    expect(r.actualCost.inputCost).toBeCloseTo((2_000_000 * 0.25) / M, 12);
  });

  it("prefers a priced entry when a bare name matches several providers", () => {
    expect(getModelPricing("claude-sonnet-4.5").input_cost_per_token).toBe(
      3 / M,
    );
  });

  it("throws a clear error when there is no price per token", () => {
    expect(() =>
      calculateRequestCost("github_copilot/gpt-4o", 1000, 500),
    ).toThrow(/No price per token/);
  });

  it("never returns NaN, for any model in the table", () => {
    const bad: string[] = [];
    for (const model of Object.keys(modelPricesData)) {
      let cost;
      try {
        cost = calculateRequestCost(model, 1000, 500, 200, 100);
      } catch {
        continue;
      }
      if (
        ![cost.actualCost, cost.uncachedCost, cost.savings].every((part) =>
          Object.values(part).every(Number.isFinite),
        )
      ) {
        bad.push(model);
      }
    }
    expect(bad).toEqual([]);
  }, 30_000);

  it("finds every model in the table by its own name", () => {
    const missing = Object.keys(modelPricesData).filter((model) => {
      try {
        getModelPricing(model);
        return false;
      } catch (e) {
        return /not found/.test((e as Error).message);
      }
    });
    expect(missing).toEqual([]);
  }, 30_000);
});
