import { describe, it, expect } from "vitest";
import {
  calculateRequestCost,
  extractTokenUsageFromResponse,
  listPricedModels,
} from "../../src/index";

// Prices from https://developers.openai.com/api/docs/pricing (22 Dec 2026), gpt-6.1-sol per MTok:
// up to 272k input tokens: $2 in, $0.10 cached, $2.50 write (30 min), $5 write (12 h), $10 out
// above:                   $4 in, $0.20 cached, $5 write, $10 write (12 h), $15 out
const MODEL = "gpt-6.1-sol";
const M = 1_000_000;

// The shape of https://developers.openai.com/api/docs/guides/prompt-caching
const USAGE = {
  input_tokens: 12000,
  input_tokens_details: {
    cached_tokens: 4000,
    cache_write_tokens: 7000,
    cache_write_tokens_details: { ttl_30m_tokens: 5000, ttl_12h_tokens: 2000 },
  },
  output_tokens: 500,
  output_tokens_details: { reasoning_tokens: 300 },
  total_tokens: 12500,
};

const response = (status: string, usage: unknown = USAGE) => ({
  id: "resp_1",
  object: "response",
  status,
  model: MODEL,
  usage,
});

const event = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

const stream = (end: string, usage: unknown = USAGE, text = "Hello") =>
  event("response.created", { response: response("in_progress", null) }) +
  event("response.output_text.delta", { delta: text }) +
  event(end, { response: response(end.replace("response.", ""), usage) });

const expected = {
  promptCacheMissTokens: 1000,
  promptCacheHitTokens: 4000,
  promptCacheWriteTokens: 7000,
  promptCacheWrite12hTokens: 2000,
  reasoningTokens: 300,
  completionTokens: 200,
  totalOutputTokens: 500,
  totalInputTokens: 12000,
  model: MODEL,
};

describe("OpenAI Responses API usage", () => {
  it("reads the cost a provider reports (OpenRouter), whole and streamed", () => {
    const usage = { ...USAGE, cost: 0.0123 };
    for (const body of [
      response("completed", usage),
      stream("response.completed", usage),
      stream("response.incomplete", usage),
    ]) {
      expect(extractTokenUsageFromResponse(body)).toEqual({
        ...expected,
        reportedCost: 0.0123,
      });
    }
    expect(
      extractTokenUsageFromResponse(
        response("completed", { ...usage, cost: null }),
      ),
    ).toEqual(expected);
  });

  it("reads a whole response", () => {
    expect(extractTokenUsageFromResponse(response("completed"))).toEqual(
      expected,
    );
  });

  it.each(["response.completed", "response.incomplete", "response.failed"])(
    "reads a stream that ends in %s",
    (end) => {
      expect(extractTokenUsageFromResponse(stream(end))).toEqual(expected);
    },
  );

  it("reads a stream with CRLF line ends", () => {
    expect(
      extractTokenUsageFromResponse(
        stream("response.completed").replace(/\n/g, "\r\n"),
      ),
    ).toEqual(expected);
  });

  it("is not fooled by what the model wrote", () => {
    const text =
      'event: error\n\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":1}}}';
    expect(
      extractTokenUsageFromResponse(stream("response.completed", USAGE, text)),
    ).toEqual(expected);
  });

  it("works without the details", () => {
    const u = extractTokenUsageFromResponse(
      response("completed", { input_tokens: 10, output_tokens: 5 }),
    );
    expect(u).toMatchObject({
      promptCacheMissTokens: 10,
      totalOutputTokens: 5,
      reasoningTokens: 0,
    });
  });

  it("throws, never answers zero, when there is no usage to read", () => {
    const cutOff = stream("response.completed").slice(0, -200);
    expect(() => extractTokenUsageFromResponse(cutOff)).toThrow(/usage/);
    expect(() =>
      extractTokenUsageFromResponse(stream("response.failed", null)),
    ).toThrow(/status failed/);
    expect(() =>
      extractTokenUsageFromResponse(response("queued", null)),
    ).toThrow(/status queued/);
  });
});

describe("OpenAI pricing by prompt length", () => {
  it("prices cached, written and new tokens each at their own rate", () => {
    const c = calculateRequestCost(MODEL, 1000, 500, 4000, 7000, 2000);
    expect(c.actualCost.totalCost).toBeCloseTo(
      (1000 * 2 + 4000 * 0.1 + 5000 * 2.5 + 2000 * 5 + 500 * 10) / M,
      12,
    );
  });

  it("keeps the short rates at exactly 272k, cached input counted", () => {
    const c = calculateRequestCost(MODEL, 72_000, 1000, 200_000);
    expect(c.actualCost.totalCost).toBeCloseTo(
      (72_000 * 2 + 200_000 * 0.1 + 1000 * 10) / M,
      12,
    );
  });

  it("prices the whole request at the long rates one token above", () => {
    const c = calculateRequestCost(MODEL, 72_001, 1000, 190_000, 10_000, 4000);
    expect(c.actualCost.totalCost).toBeCloseTo(
      (72_001 * 4 + 190_000 * 0.2 + 6000 * 5 + 4000 * 10 + 1000 * 15) / M,
      12,
    );
  });

  it("leaves a model without that tier alone", () => {
    const c = calculateRequestCost("gpt-4o-mini", 300_000, 1000);
    expect(c.actualCost.totalCost).toBeCloseTo(
      (300_000 * 0.15 + 1000 * 0.6) / M,
      12,
    );
  });

  it("lists a provider's own model names", () => {
    const models = listPricedModels("openai");
    expect(models).toContain(MODEL);
    expect(models.some((m) => m.includes("/") || m.includes("claude"))).toBe(
      false,
    );
  });
});
