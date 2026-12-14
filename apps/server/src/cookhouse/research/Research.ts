import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

import {
  cleanText,
  htmlToDocument,
  jsonText,
  MAX_TITLE_CHARS,
  markupToText,
  plainText,
} from "./extractText.ts";
import {
  type FetchLimits,
  type FetchPolicy,
  type Fetched,
  checkUrl,
  layerClient,
  publicFetchPolicy,
  safeFetch,
} from "./SafeFetch.ts";
import { isPublicText } from "./publicText.ts";
import { isResearchError, ResearchError } from "./ResearchError.ts";

/** Evidence for citation. `title` and `text` are untrusted third-party content. */
export type Source = {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly retrievedAt: string;
};

export class Research extends Context.Service<
  Research,
  {
    /** Finds relevant sources in Wikipedia and Crossref scholarly abstracts. */
    readonly search: (query: string) => Effect.Effect<ReadonlyArray<Source>, ResearchError>;
    /** Reads a bounded excerpt of a public page or data response. */
    readonly read: (url: string) => Effect.Effect<ReadonlyArray<Source>, ResearchError>;
  }
>()("t3/cookhouse/research/Research") {}

export const MAX_QUERY_CHARS = 300;
export const MAX_READ_TEXT_CHARS = 12_000;
const MAX_SEARCH_TEXT_CHARS = 1_500;
const WIKIPEDIA_RESULTS = 4;
const CROSSREF_RESULTS = 3;

const API_LIMITS: FetchLimits = { maxBytes: 1024 * 1024, timeoutMs: 10_000, maxRedirects: 1 };
const PAGE_LIMITS: FetchLimits = { maxBytes: 2 * 1024 * 1024, timeoutMs: 15_000, maxRedirects: 4 };

const WikipediaResponse = Schema.Struct({
  error: Schema.optional(Schema.Never),
  query: Schema.optional(
    Schema.Struct({
      pages: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          fullurl: Schema.String,
          index: Schema.optional(Schema.Number),
          extract: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
});

const CrossrefResponse = Schema.Struct({
  message: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        DOI: Schema.String,
        title: Schema.optional(Schema.Array(Schema.String)),
        abstract: Schema.optional(Schema.String),
        "container-title": Schema.optional(Schema.Array(Schema.String)),
        published: Schema.optional(
          Schema.Struct({
            "date-parts": Schema.optional(Schema.Array(Schema.Array(Schema.NullOr(Schema.Number)))),
          }),
        ),
      }),
    ),
  }),
});

const decodeWikipedia = Schema.decodeUnknownEffect(Schema.fromJsonString(WikipediaResponse));
const decodeCrossref = Schema.decodeUnknownEffect(Schema.fromJsonString(CrossrefResponse));

const isJson = (mime: string) => /^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json$/.test(mime);

const decodeText = (fetched: Fetched, fatal = false) => {
  const label = fetched.charset ?? "utf-8";
  // An unknown or hostile charset label falls back to UTF-8 rather than failing the read.
  const decoder = (() => {
    try {
      return new TextDecoder(label, { fatal });
    } catch {
      return new TextDecoder("utf-8", { fatal });
    }
  })();
  return decoder.decode(fetched.body);
};

const citationUrl = (value: string): string | undefined => {
  const checked = checkUrl(publicFetchPolicy, value);
  return isResearchError(checked) ? undefined : checked.url.href;
};

const safeEvidence = (source: Pick<Source, "text" | "title">) =>
  isPublicText(source.title) && isPublicText(source.text);

const isoNow = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const PUBLIC_ENDPOINTS = {
  wikipedia: "https://en.wikipedia.org/w/api.php",
  crossref: "https://api.crossref.org/works",
};

const make = Effect.fnUntraced(function* (policy: FetchPolicy, endpoints: typeof PUBLIC_ENDPOINTS) {
  const client = yield* HttpClient.HttpClient;
  const fetch = (limits: FetchLimits, url: string, accept: string) =>
    safeFetch(limits, policy, url, accept).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
    );
  // Untraced: each caller's named span covers the request and the parse.
  const fetchJson = Effect.fnUntraced(function* (url: string) {
    const fetched = yield* fetch(API_LIMITS, url, "application/json");
    const host = fetched.url.hostname;
    if (!isJson(fetched.contentType))
      return yield* new ResearchError({ reason: "upstream-format", host });
    return { json: decodeText(fetched), host };
  });
  // JSON and schema errors can contain the upstream response, including credentials.
  const upstreamFormat = (host: string) => () =>
    new ResearchError({ reason: "upstream-format", host });

  const searchWikipedia = Effect.fn("Research.searchWikipedia")(function* (query: string) {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      generator: "search",
      gsrsearch: query,
      gsrnamespace: "0",
      gsrlimit: String(WIKIPEDIA_RESULTS),
      prop: "extracts|info",
      inprop: "url",
      exintro: "1",
      explaintext: "1",
      exlimit: String(WIKIPEDIA_RESULTS),
      exchars: "1200",
      redirects: "1",
    });
    const { json, host } = yield* fetchJson(`${endpoints.wikipedia}?${params}`);
    const response = yield* decodeWikipedia(json).pipe(Effect.mapError(upstreamFormat(host)));
    const retrievedAt = yield* isoNow;
    return [...(response.query?.pages ?? [])]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .slice(0, WIKIPEDIA_RESULTS)
      .flatMap((page): ReadonlyArray<Source> => {
        const url = citationUrl(page.fullurl);
        const text = cleanText(page.extract ?? "", MAX_SEARCH_TEXT_CHARS);
        const title = cleanText(page.title, MAX_TITLE_CHARS);
        return url === undefined || text === "" || title === ""
          ? []
          : [{ url, title: `${title} (Wikipedia)`, text, retrievedAt }];
      });
  });

  const searchCrossref = Effect.fn("Research.searchCrossref")(function* (query: string) {
    const params = new URLSearchParams({
      query,
      rows: String(CROSSREF_RESULTS),
      filter: "has-abstract:true",
      select: "DOI,title,abstract,container-title,published",
    });
    const { json, host } = yield* fetchJson(`${endpoints.crossref}?${params}`);
    const response = yield* decodeCrossref(json).pipe(Effect.mapError(upstreamFormat(host)));
    const retrievedAt = yield* isoNow;
    return response.message.items
      .slice(0, CROSSREF_RESULTS)
      .flatMap((item): ReadonlyArray<Source> => {
        if (!item.DOI.isWellFormed() || !/^10\.\d+\/.+/.test(item.DOI)) return [];
        const url = citationUrl(
          `https://doi.org/${item.DOI.split("/").map(encodeURIComponent).join("/")}`,
        );
        const title = markupToText(item.title?.[0] ?? "", MAX_TITLE_CHARS).replace(/\s+/g, " ");
        const abstract = markupToText(item.abstract ?? "", MAX_SEARCH_TEXT_CHARS);
        if (url === undefined || title === "" || abstract === "") return [];
        const venue = cleanText(item["container-title"]?.[0] ?? "", 200);
        const year = item.published?.["date-parts"]?.[0]?.[0];
        const published = [venue, typeof year === "number" ? String(year) : ""]
          .filter((part) => part !== "")
          .join(", ");
        const text = published === "" ? abstract : `Published: ${published}.\n${abstract}`;
        return [{ url, title, text, retrievedAt }];
      });
  });

  const search = Effect.fn("Research.search")(function* (query: string) {
    const cleaned =
      typeof query === "string" && query.length <= MAX_QUERY_CHARS * 4
        ? cleanText(query, Infinity)
        : "";
    if (cleaned === "" || cleaned.length > MAX_QUERY_CHARS || !isPublicText(cleaned)) {
      return yield* new ResearchError({ reason: "invalid-input" });
    }
    const normalized = cleaned.replace(/\s+/g, " ");
    // One provider failing still returns the other's sources; both failing is an error.
    const results = yield* Effect.forEach(
      [searchWikipedia, searchCrossref],
      (provider) => Effect.result(provider(normalized)),
      { concurrency: "unbounded" },
    );
    const sources = results
      .flatMap((result) => (Result.isSuccess(result) ? result.success : []))
      .filter(safeEvidence);
    const failure = results.find(Result.isFailure);
    if (sources.length === 0 && failure !== undefined) return yield* failure.failure;
    const seen = new Set<string>();
    return sources.filter((source) => !seen.has(source.url) && seen.add(source.url));
  });

  const read = Effect.fn("Research.read")(function* (url: string) {
    if (typeof url !== "string") return yield* new ResearchError({ reason: "invalid-input" });
    const fetched = yield* fetch(
      PAGE_LIMITS,
      url.trim(),
      "text/html,application/xhtml+xml,application/json,text/plain,text/csv,text/tab-separated-values",
    );
    const host = fetched.url.hostname;
    const markup =
      fetched.contentType === "text/html" || fetched.contentType === "application/xhtml+xml";
    const json = isJson(fetched.contentType);
    if (
      !markup &&
      !json &&
      !["text/plain", "text/csv", "text/tab-separated-values"].includes(fetched.contentType)
    ) {
      return yield* new ResearchError({ reason: "unsupported-content", host });
    }
    const document = yield* Effect.try({
      try: () => {
        if (markup) return htmlToDocument(decodeText(fetched), MAX_READ_TEXT_CHARS);
        if (json) {
          const raw = new TextDecoder("utf-8", { fatal: true }).decode(fetched.body);
          return { title: "", text: jsonText(raw, MAX_READ_TEXT_CHARS) };
        }
        const raw = decodeText(fetched, true);
        return {
          title: "",
          text: raw.includes("\0")
            ? ""
            : plainText(raw, MAX_READ_TEXT_CHARS, fetched.contentType !== "text/plain"),
        };
      },
      catch: upstreamFormat(host),
    });
    if (document.text.trim() === "" || !safeEvidence(document)) {
      return yield* new ResearchError({ reason: "unsupported-content", host });
    }
    const retrievedAt = yield* isoNow;
    const source: Source = {
      url: fetched.url.href,
      title: document.title === "" ? host : document.title,
      text: document.text,
      retrievedAt,
    };
    return [source];
  });

  return Research.of({ search, read });
});

/**
 * The service over a fetch policy, with its own guarded HTTP client: it never uses an
 * application client, whose connections would skip the policy. Tests pass a loopback policy.
 */
export const layerWith = (
  policy: FetchPolicy,
  endpoints: typeof PUBLIC_ENDPOINTS = PUBLIC_ENDPOINTS,
) => Layer.effect(Research, make(policy, endpoints)).pipe(Layer.provide(layerClient(policy)));

export const layer = layerWith(publicFetchPolicy);
