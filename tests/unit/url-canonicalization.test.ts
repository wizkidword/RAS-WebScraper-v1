import { describe, expect, it } from "vitest";
import { canonicalizeHttpUrl, validateDeclaredCanonicalUrl } from "../../src/shared/url-canonicalization";

describe("crawl URL canonicalization", () => {
  it("normalizes hostnames, default ports, fragments, paths, tracker parameters, and query ordering", () => {
    expect(canonicalizeHttpUrl("HTTPS://EXAMPLE.COM.:443?z=9&utm_source=newsletter&a=1#section")).toBe(
      "https://example.com/?a=1&z=9"
    );
  });

  it("preserves non-tracking query parameters and can preserve original parameter order", () => {
    expect(canonicalizeHttpUrl("https://example.com/search?token=keep&b=2&a=1")).toBe(
      "https://example.com/search?a=1&b=2&token=keep"
    );
    expect(canonicalizeHttpUrl("https://example.com/search?b=2&a=1", { sortQueryParameters: false })).toBe(
      "https://example.com/search?b=2&a=1"
    );
  });

  it("applies custom tracking rules without dropping unrelated parameters", () => {
    expect(
      canonicalizeHttpUrl("https://example.com/?campaign=summer&product=card", {
        trackingParameterPatterns: ["campaign"]
      })
    ).toBe("https://example.com/?product=card");
  });

  it("rejects unsafe inputs and only accepts declared canonicals on the final page host", () => {
    expect(canonicalizeHttpUrl("file:///C:/secret.txt")).toBeNull();
    expect(canonicalizeHttpUrl("https://user:pass@example.com/private")).toBeNull();
    expect(validateDeclaredCanonicalUrl("/products?utm_source=mail", "https://example.com/current")).toBe(
      "https://example.com/products"
    );
    expect(validateDeclaredCanonicalUrl("https://other.example/products", "https://example.com/current")).toBeNull();
  });
});
