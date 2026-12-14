import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";

import { isPublicText } from "./publicText.ts";
import { isResearchError, ResearchError, type ResearchErrorReason } from "./ResearchError.ts";

// Allowlist: an IPv4 address outside every IANA special-purpose range, or an IPv6 address in
// global unicast 2000::/3 outside its special ranges. That leaves out loopback, private, link-local
// (cloud metadata), CGNAT, multicast, IPv4-mapped/compatible, NAT64, 6to4, Teredo and ULA forms.
const NOT_GLOBAL_V4 = new NodeNet.BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  NOT_GLOBAL_V4.addSubnet(network, prefix, "ipv4");
}
const GLOBAL_UNICAST_V6 = new NodeNet.BlockList();
GLOBAL_UNICAST_V6.addSubnet("2000::", 3, "ipv6");
const NOT_GLOBAL_V6 = new NodeNet.BlockList();
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["2620:4f:8000::", 48],
  ["3fff::", 20],
] as const) {
  NOT_GLOBAL_V6.addSubnet(network, prefix, "ipv6");
}

// A public address assigned to this machine still reaches its own listeners.
const isOwnAddress = (address: string, family: 4 | 6): boolean =>
  Object.values(NodeOS.networkInterfaces())
    .flat()
    .some(
      (entry) =>
        entry !== undefined &&
        entry.family === (family === 4 ? "IPv4" : "IPv6") &&
        entry.address.toLowerCase() === address.toLowerCase(),
    );

export const isPublicAddress = (address: string): boolean => {
  const bare = address.split("%", 1)[0]!;
  const family = NodeNet.isIP(bare);
  if (family === 4) return !NOT_GLOBAL_V4.check(bare, "ipv4") && !isOwnAddress(bare, 4);
  return (
    family === 6 &&
    bare === address &&
    GLOBAL_UNICAST_V6.check(bare, "ipv6") &&
    !NOT_GLOBAL_V6.check(bare, "ipv6") &&
    !isOwnAddress(bare, 6)
  );
};

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".intranet",
  ".private",
  ".corp",
  ".home",
  ".lan",
  ".home.arpa",
  ".arpa",
  ".onion",
  ".test",
  ".invalid",
  ".example",
];

const MAX_URL_LENGTH = 2048;

/** The host as it is connected to: lower case, brackets and one trailing dot removed. */
const hostOf = (url: URL) =>
  url.hostname
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.$/, "")
    .toLowerCase();

export interface FetchPolicy {
  readonly resolve: (host: string) => Promise<ReadonlyArray<NodeDns.LookupAddress>>;
  readonly isAllowedAddress: (address: string) => boolean;
  readonly isAllowedHostName: (host: string) => boolean;
  readonly isAllowedPort: (url: URL) => boolean;
}

const isPublicHostName = (host: string) =>
  host.includes(".") &&
  host.length <= 253 &&
  /^[a-z0-9.-]+$/.test(host) &&
  !BLOCKED_SUFFIXES.some((suffix) => `.${host}`.endsWith(suffix));

export const publicFetchPolicy: FetchPolicy = {
  resolve: (host) => NodeDns.promises.lookup(host, { all: true, verbatim: true }),
  isAllowedAddress: isPublicAddress,
  isAllowedHostName: isPublicHostName,
  // Enforce HTTPS on every hop, including redirects.
  isAllowedPort: (url) => url.protocol === "https:" && url.port === "",
};

/** Parses and checks a URL before any connection. Address checks happen again at connect. */
export const checkUrl = (
  policy: FetchPolicy,
  input: string,
): { readonly url: URL; readonly host: string } | ResearchError => {
  if (input.length === 0 || input.length > MAX_URL_LENGTH) {
    return new ResearchError({ reason: "invalid-input" });
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return new ResearchError({ reason: "invalid-input" });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return new ResearchError({ reason: "invalid-input" });
  }
  const host = hostOf(url);
  if (url.username !== "" || url.password !== "" || !policy.isAllowedPort(url)) {
    return new ResearchError({ reason: "blocked-destination", host });
  }
  const literal = NodeNet.isIP(host) !== 0;
  if (literal ? !policy.isAllowedAddress(host) : !policy.isAllowedHostName(host)) {
    return new ResearchError({ reason: "blocked-destination", host });
  }
  url.hash = "";
  if (url.href.length > MAX_URL_LENGTH || !isPublicText(url.href)) {
    return new ResearchError({ reason: "invalid-input" });
  }
  return { url, host };
};

const BLOCKED = Symbol.for("cookhouse/research/blockedAddress");

/** The only lookup connections use, so the checked answer is the connected one (no rebinding). */
const makeLookup =
  (policy: FetchPolicy): NodeNet.LookupFunction =>
  (hostname, options, callback) => {
    policy.resolve(hostname).then(
      (addresses) => {
        const wanted =
          options.family === 4 || options.family === 6
            ? addresses.filter((entry) => entry.family === options.family)
            : addresses;
        if (
          wanted.length === 0 ||
          addresses.some((entry) => !policy.isAllowedAddress(entry.address))
        ) {
          const error = Object.assign(new Error(`${hostname} is not public`), {
            code: "ECONNREFUSED",
            [BLOCKED]: true,
          });
          return callback(error, "");
        }
        if (options.all === true) return callback(null, [...wanted]);
        const [first] = wanted;
        return callback(null, first!.address, first!.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, ""),
    );
  };

/**
 * An HTTP client whose every connection goes through the policy's lookup. Its agents are its
 * own, never the global one that may carry an environment proxy (whose address would be the one
 * checked), and keep no sockets alive between hops.
 */
export const layerClient = (policy: FetchPolicy) =>
  NodeHttpClient.layerNodeHttpOptions({ lookup: makeLookup(policy), keepAlive: false });

export interface FetchLimits {
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly maxRedirects: number;
}

export interface Fetched {
  readonly url: URL;
  readonly contentType: string;
  readonly charset: string | undefined;
  readonly body: Uint8Array;
}

const USER_AGENT = "cookhouse-research/0.1 (+https://github.com/Arasuo/cookhouse-app)";
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const causeChain = (error: unknown): ReadonlyArray<unknown> => {
  const chain: Array<unknown> = [];
  for (let current = error; current !== undefined && chain.length < 8;) {
    chain.push(current);
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? current.cause
        : undefined;
  }
  return chain;
};

const transportReason = (error: HttpClientError.HttpClientError): ResearchErrorReason => {
  const chain = causeChain(error);
  if (chain.some((cause) => typeof cause === "object" && cause !== null && BLOCKED in cause)) {
    return "blocked-destination";
  }
  const unresolved = chain.some(
    (cause) =>
      typeof cause === "object" &&
      cause !== null &&
      "code" in cause &&
      (cause.code === "ENOTFOUND" || cause.code === "EAI_AGAIN"),
  );
  return unresolved ? "unresolvable-host" : "network";
};

const concat = (chunks: ReadonlyArray<Uint8Array>, size: number) => {
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
};

/**
 * GET with no credentials, cookies, referrer or trace headers; every hop's URL and connected
 * address are checked, and redirects are followed by hand up to the limit. Bodies are read
 * uncompressed and stop at the byte limit. One deadline covers all hops.
 */
export const safeFetch = Effect.fn("Research.safeFetch")(function* (
  limits: FetchLimits,
  policy: FetchPolicy,
  input: string,
  accept: string,
) {
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);
  const checked = checkUrl(policy, input);
  if (isResearchError(checked)) return yield* checked;
  yield* Effect.annotateCurrentSpan({ "research.host": checked.host });

  // Untraced: one hop of the span above.
  const hop = Effect.fnUntraced(function* (url: URL, host: string) {
    const response = yield* client
      .get(url, {
        headers: {
          "user-agent": USER_AGENT,
          accept,
          "accept-encoding": "identity",
          "accept-language": "en",
        },
      })
      .pipe(
        Effect.mapError(
          (cause) => new ResearchError({ reason: transportReason(cause), host, cause }),
        ),
      );
    const status = response.status;
    if (REDIRECTS.has(status)) {
      const location = response.headers["location"];
      if (location === undefined || location.length > MAX_URL_LENGTH) {
        return yield* new ResearchError({ reason: "upstream-format", host, status });
      }
      const next = URL.parse(location, url.href);
      if (next === null) {
        return yield* new ResearchError({ reason: "upstream-format", host, status });
      }
      return { redirect: next.href } as const;
    }
    if (status < 200 || status > 299) {
      return yield* new ResearchError({ reason: "http-status", host, status });
    }
    const declared = Number(response.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limits.maxBytes) {
      return yield* new ResearchError({ reason: "too-large", host });
    }
    const encoding = (response.headers["content-encoding"] ?? "identity").trim().toLowerCase();
    if (encoding !== "identity" && encoding !== "") {
      return yield* new ResearchError({ reason: "unsupported-content", host });
    }
    const [mime = "", ...params] = (response.headers["content-type"] ?? "")
      .toLowerCase()
      .split(";")
      .map((part) => part.trim());
    const charset = params
      .find((param) => param.startsWith("charset="))
      ?.slice("charset=".length)
      .replace(/^"|"$/g, "");
    const read = yield* response.stream.pipe(
      Stream.mapError(
        (cause) => new ResearchError({ reason: transportReason(cause), host, cause }),
      ),
      Stream.runFoldEffect(
        () => ({ chunks: [] as Array<Uint8Array>, size: 0 }),
        (acc, chunk) => {
          acc.size += chunk.length;
          if (acc.size > limits.maxBytes) {
            return Effect.fail(new ResearchError({ reason: "too-large", host }));
          }
          acc.chunks.push(chunk);
          return Effect.succeed(acc);
        },
      ),
    );
    const fetched: Fetched = {
      url,
      contentType: mime,
      charset,
      body: concat(read.chunks, read.size),
    };
    return { fetched } as const;
  });

  const follow = Effect.fnUntraced(function* () {
    let current = checked;
    for (let count = 0; count <= limits.maxRedirects; count++) {
      const result = yield* Effect.scoped(hop(current.url, current.host));
      if ("fetched" in result) return result.fetched;
      const next = checkUrl(policy, result.redirect);
      if (isResearchError(next)) return yield* next;
      current = next;
    }
    return yield* new ResearchError({ reason: "too-many-redirects", host: checked.host });
  });

  return yield* follow().pipe(
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.timeoutOrElse({
      duration: limits.timeoutMs,
      orElse: () => Effect.fail(new ResearchError({ reason: "timeout", host: checked.host })),
    }),
  );
});
