import { describe, expect, it } from "@effect/vitest";

import { isResearchError } from "./ResearchError.ts";
import { checkUrl, isPublicAddress, publicFetchPolicy } from "./SafeFetch.ts";

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.100.100.200",
    "0.0.0.0",
    "255.255.255.255",
    "224.0.0.1",
    "198.18.0.1",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::127.0.0.1",
    "fe80::1",
    "fc00::1",
    "fd00:ec2::254",
    "64:ff9b::a9fe:a9fe",
    "2002:a9fe:a9fe::1",
    "2001:0:4136:e378::1",
    "2001:db8::1",
    "ff02::1",
    "2606:4700:4700::1111%eth0",
    "not-an-ip",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["8.8.8.8", "208.80.154.224", "2606:4700:4700::1111", "2620:0:861:ed1a::1"])(
    "accepts %s",
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe("checkUrl", () => {
  const reason = (input: string) => {
    const result = checkUrl(publicFetchPolicy, input);
    return isResearchError(result) ? result.reason : "ok";
  };

  it.each([
    ["", "invalid-input"],
    ["not a url", "invalid-input"],
    ["file:///etc/passwd", "invalid-input"],
    ["javascript:alert(1)", "invalid-input"],
    ["data:text/html,hi", "invalid-input"],
    ["ftp://example.com/", "invalid-input"],
    ["gopher://example.com/", "invalid-input"],
    [`https://example.com/${"a".repeat(2100)}`, "invalid-input"],
    ["https://user:pass@example.com/", "blocked-destination"],
    ["https://user@example.com/", "blocked-destination"],
    ["https://example.com:8443/", "blocked-destination"],
    ["http://example.com:22/", "blocked-destination"],
    ["https://localhost/", "blocked-destination"],
    ["https://LOCALHOST./", "blocked-destination"],
    ["https://api.localhost/", "blocked-destination"],
    ["https://printer.local/", "blocked-destination"],
    ["https://metadata.google.internal/computeMetadata/v1/", "blocked-destination"],
    ["https://router.home.arpa/", "blocked-destination"],
    ["https://intranet/", "blocked-destination"],
    ["https://127.0.0.1/", "blocked-destination"],
    ["https://127.1/", "blocked-destination"],
    ["https://2130706433/", "blocked-destination"],
    ["https://0x7f000001/", "blocked-destination"],
    ["https://0177.0.0.1/", "blocked-destination"],
    ["https://169.254.169.254/latest/meta-data/", "blocked-destination"],
    ["https://[::1]/", "blocked-destination"],
    ["https://[::ffff:127.0.0.1]/", "blocked-destination"],
    ["https://[fd00:ec2::254]/", "blocked-destination"],
    ["https://0.0.0.0/", "blocked-destination"],
    ["https://exa_mple.com/", "blocked-destination"],
    ["https://en.wikipedia.org/wiki/Bread", "ok"],
    ["http://example.org/page?q=1", "blocked-destination"],
    ["https://example.org/page?q=1", "ok"],
    ["https://example.com:443/", "ok"],
    ["https://8.8.8.8/", "ok"],
  ])("%s → %s", (input, expected) => {
    expect(reason(input)).toBe(expected);
  });

  it("drops the fragment and keeps the normalized host", () => {
    const result = checkUrl(publicFetchPolicy, "https://Example.COM./a#secret");
    if (isResearchError(result)) throw result;
    expect(result.url.href).toBe("https://example.com./a");
    expect(result.host).toBe("example.com");
  });

  it("keeps the URL out of the error message", () => {
    const result = checkUrl(publicFetchPolicy, "http://10.0.0.1/secret-path?token=abc");
    expect(isResearchError(result) && result.message).toBe(
      "The address is not a public web destination: 10.0.0.1.",
    );
  });
});
