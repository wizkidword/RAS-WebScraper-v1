import { describe, expect, it } from "vitest";
import { createUrlRuleEvaluator, validateUrlRuleSettings } from "../../src/shared/url-rules";

describe("advanced page URL rules", () => {
  it("applies include rules as an allowlist while exclusions take precedence", () => {
    const evaluator = createUrlRuleEvaluator({
      includePathPrefixes: ["/articles"],
      excludePathPrefixes: ["/articles/private"],
      includeRegex: ["/press/\\d+$"],
      excludeRegex: ["[?&]preview=true(?:&|$)"],
      retainQueryParameters: [],
      removeQueryParameters: []
    });

    expect(evaluator.evaluate("https://example.test/articles/42")).toMatchObject({
      accepted: true,
      normalizedUrl: "https://example.test/articles/42"
    });
    expect(evaluator.evaluate("https://example.test/press/42")).toMatchObject({ accepted: true });
    expect(evaluator.evaluate("https://example.test/articles/private/42")).toMatchObject({
      accepted: false,
      skip: { rule: "exclude-path:/articles/private" }
    });
    expect(evaluator.evaluate("https://example.test/articles/42?preview=true")).toMatchObject({
      accepted: false,
      skip: { rule: "exclude-regex:[?&]preview=true(?:&|$)" }
    });
    expect(evaluator.evaluate("https://example.test/articles-old/42")).toMatchObject({
      accepted: false,
      skip: { rule: "include-rule-miss" }
    });
  });

  it("normalizes page query parameters before queueing without applying the rule to assets", () => {
    const defaultRules = createUrlRuleEvaluator({
      includePathPrefixes: [],
      excludePathPrefixes: [],
      includeRegex: [],
      excludeRegex: [],
      retainQueryParameters: [],
      removeQueryParameters: ["ref", "session_*"]
    });
    expect(defaultRules.normalize("https://example.test/products?utm_source=ad&page=2&ref=mail&session_id=one")).toBe(
      "https://example.test/products?page=2"
    );

    const retentionRules = createUrlRuleEvaluator({
      includePathPrefixes: [],
      excludePathPrefixes: [],
      includeRegex: [],
      excludeRegex: [],
      retainQueryParameters: ["page", "utm_source"],
      removeQueryParameters: ["utm_source"]
    });
    expect(retentionRules.normalize("https://example.test/products?utm_source=ad&page=2&category=cards")).toBe(
      "https://example.test/products?page=2"
    );
  });

  it("rejects malformed paths, expressions, and query-name patterns", () => {
    expect(() => validateUrlRuleSettings({
      includePathPrefixes: ["articles"],
      excludePathPrefixes: [],
      includeRegex: [],
      excludeRegex: [],
      retainQueryParameters: [],
      removeQueryParameters: []
    })).toThrow("Path-prefix rules are invalid.");
    expect(() => validateUrlRuleSettings({
      includePathPrefixes: [],
      excludePathPrefixes: [],
      includeRegex: ["("],
      excludeRegex: [],
      retainQueryParameters: [],
      removeQueryParameters: []
    })).toThrow("Regular-expression rules are invalid.");
    expect(() => validateUrlRuleSettings({
      includePathPrefixes: [],
      excludePathPrefixes: [],
      includeRegex: [],
      excludeRegex: [],
      retainQueryParameters: ["bad name"],
      removeQueryParameters: []
    })).toThrow("Query-parameter rules are invalid.");
  });
});
