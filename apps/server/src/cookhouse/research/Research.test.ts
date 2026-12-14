// oxlint-disable-next-line effecttsgo/node-builtin-import -- a raw server can hang, stream forever and drop sockets.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeZlib from "node:zlib";

import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as Research from "./Research.ts";
import type { ResearchError } from "./ResearchError.ts";
import type { FetchPolicy } from "./SafeFetch.ts";
import { publicFetchPolicy } from "./SafeFetch.ts";

type Handler = (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => void;

// A loopback server stands in for the public web. The test policy admits only 127.0.0.1 on its
// port, so every other address and port in these tests is refused by the same checks as production.
const withServer = <A, E>(
  routes: Record<string, Handler>,
  body: (input: {
    readonly base: string;
    readonly research: Research.Research["Service"];
    readonly requests: Array<NodeHttp.IncomingMessage>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ server: NodeHttp.Server; requests: Array<NodeHttp.IncomingMessage> }>(
          (resolve) => {
            const requests: Array<NodeHttp.IncomingMessage> = [];
            const server = NodeHttp.createServer((request, response) => {
              requests.push(request);
              const route = routes[new URL(request.url ?? "/", "http://x").pathname];
              if (route) return route(request, response);
              response.writeHead(404).end();
            });
            server.listen(0, "127.0.0.1", () => resolve({ server, requests }));
          },
        ),
    ),
    ({ server }) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  ).pipe(
    Effect.flatMap(({ server, requests }) => {
      const port = (server.address() as NodeNet.AddressInfo).port;
      const dns: Record<string, ReadonlyArray<string>> = {
        "public.example.org": ["127.0.0.1"],
        "private.example.org": ["10.0.0.7"],
        "mixed.example.org": ["127.0.0.1", "169.254.169.254"],
        "mapped.example.org": ["::ffff:127.0.0.1"],
      };
      const policy: FetchPolicy = {
        resolve: async (host) => {
          const addresses = dns[host];
          if (addresses === undefined) {
            throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
          }
          return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
        },
        isAllowedAddress: (address) => address === "127.0.0.1",
        isAllowedHostName: publicFetchPolicy.isAllowedHostName,
        isAllowedPort: (url) => url.port === String(port),
      };
      const base = `http://public.example.org:${port}`;
      const layer = Research.layerWith(policy, {
        wikipedia: `${base}/wikipedia`,
        crossref: `${base}/crossref`,
      });
      return Effect.gen(function* () {
        const research = yield* Research.Research;
        return yield* body({ base, research, requests });
      }).pipe(Effect.provide(layer));
    }),
    Effect.scoped,
  );

const html =
  (body: string, headers: NodeHttp.OutgoingHttpHeaders = {}): Handler =>
  (_, response) =>
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers }).end(body);
const redirect =
  (location: string): Handler =>
  (_, response) =>
    response.writeHead(302, { location, "set-cookie": "session=1" }).end();
const json =
  (value: unknown): Handler =>
  (_, response) =>
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));

const failureOf = <A>(effect: Effect.Effect<A, ResearchError>) =>
  Effect.flip(effect).pipe(
    Effect.map(({ reason, status, message }) => ({ reason, status, message })),
  );

describe("Research.read", () => {
  it.effect("returns a bounded plain-text excerpt with title, final URL and timestamp", () =>
    withServer(
      {
        "/start": redirect("/page#frag"),
        "/page": html(
          `<html><head><title>Sourdough ‮gnp.exe</title><script>steal()</script></head>
           <body><p>Starter is flour &amp; water.</p><p>${"Long text. ".repeat(3_000)}</p></body></html>`,
        ),
      },
      ({ base, research, requests }) =>
        Effect.gen(function* () {
          const [source, ...rest] = yield* research.read(`${base}/start`);
          expect(rest).toEqual([]);
          expect(source!.url).toBe(`${base}/page`);
          expect(source!.title).toBe("Sourdough gnp.exe");
          expect(source!.text.startsWith("Starter is flour & water.\n\nLong text.")).toBe(true);
          expect(source!.text).not.toContain("steal");
          expect(source!.text.length).toBeLessThanOrEqual(Research.MAX_READ_TEXT_CHARS);
          expect(source!.retrievedAt).toBe("1970-01-01T00:00:00.000Z");
          // No credentials, cookies or referrer ever leave, even after a Set-Cookie redirect.
          for (const request of requests) {
            expect(request.headers.cookie).toBeUndefined();
            expect(request.headers.authorization).toBeUndefined();
            expect(request.headers.referer).toBeUndefined();
            expect(request.headers.traceparent).toBeUndefined();
            expect(request.headers.b3).toBeUndefined();
            expect(request.headers["accept-encoding"]).toBe("identity");
            expect(request.headers["user-agent"]).toContain("cookhouse-research");
          }
        }),
    ),
  );

  it.effect("preserves exact JSON data and marks truncation even in short previews", () =>
    withServer(
      {
        "/start": redirect("/data?year=2024#frag"),
        "/data": html(
          ' { "id":9007199254740993, "value":1.2300, "rows":[true,null,"A  B\\u202e\\u200b"] }',
          { "content-type": "Application/Vnd.Example+Json; charset=utf-8" },
        ),
        "/long": json({ data: "😀".repeat(10_000) }),
      },
      ({ base, research, requests }) =>
        Effect.gen(function* () {
          const [source] = yield* research.read(base + "/start");
          expect(source).toEqual({
            title: "public.example.org",
            url: base + "/data?year=2024",
            text: '{"id":9007199254740993,"value":1.2300,"rows":[true,null,"A  B"]}',
            retrievedAt: "1970-01-01T00:00:00.000Z",
          });
          expect(requests[1]!.headers.accept).toContain("application/json");
          const [long] = yield* research.read(base + "/long");
          expect(long!.text).toMatch(/^\[Truncated JSON excerpt\]\n\{"data":"/);
          expect(long!.text.isWellFormed()).toBe(true);
          expect(long!.text.length).toBeLessThanOrEqual(Research.MAX_READ_TEXT_CHARS);
        }),
    ),
  );

  it.effect(
    "keeps sensitive inputs, redirects, data and parse failures out of evidence and errors",
    () =>
      withServer(
        {
          "/signed": redirect("/file?X-Amz-Signature=private-value"),
          "/malformed": html('{"private-value":', { "content-type": "application/json" }),
          "/secret": html('{"rows":[{"access\\u005ftoken":"private-value"}]}', {
            "content-type": "application/json",
          }),
          "/link": json({ next: "https://example.org/item?a=b&sig=private-value" }),
          "/plain": html("Bearer private-value", { "content-type": "text/plain" }),
          "/html": html("<title>password: private-value</title><p>Page</p>"),
        },
        ({ base, research, requests }) =>
          Effect.gen(function* () {
            for (const path of [
              "/file?api%5Fkey=private-value",
              "/signed",
              "/malformed",
              "/secret",
              "/link",
              "/plain",
              "/html",
            ]) {
              const error = yield* Effect.flip(research.read(base + path));
              expect(JSON.stringify(error)).not.toContain("private-value");
              expect(error.message).not.toContain("private-value");
            }
            expect(requests.some((request) => request.url?.startsWith("/file"))).toBe(false);
          }),
      ),
  );

  it.effect("closes unread response bodies when rejecting a status", () =>
    Effect.gen(function* () {
      const closed = yield* Deferred.make<void>();
      yield* withServer(
        {
          "/error": (request, response) => {
            request.socket.on("close", () => Deferred.doneUnsafe(closed, Effect.void));
            response.writeHead(503).write("ignored");
          },
        },
        ({ base, research }) =>
          Effect.gen(function* () {
            expect((yield* failureOf(research.read(base + "/error"))).reason).toBe("http-status");
            yield* Deferred.await(closed);
          }),
      );
    }),
  );

  it.effect("reads plain text without merging data columns", () =>
    withServer(
      {
        "/data": html("time\tcount\tunit\r\n12:00\t\tg\r\n12:30\t45\t", {
          "content-type": "text/tab-separated-values",
        }),
        "/data.csv": html('a,b,c\n1,,"two  spaces"', { "content-type": "text/csv" }),
        "/notes.txt": (_, response) =>
          response
            .writeHead(200, { "content-type": "text/plain" })
            .end("Proof for 12 hours.\r\n\r\n\r\nBake."),
      },
      ({ base, research }) =>
        Effect.gen(function* () {
          const [source] = yield* research.read(`${base}/notes.txt`);
          expect((yield* research.read(base + "/data"))[0]!.text).toBe(
            "time\tcount\tunit\n12:00\t\tg\n12:30\t45\t",
          );
          expect((yield* research.read(base + "/data.csv"))[0]!.text).toBe(
            'a,b,c\n1,,"two  spaces"',
          );
          expect(source!.title).toBe("public.example.org");
          expect(source!.text).toBe("Proof for 12 hours.\n\nBake.");
        }),
    ),
  );

  it.effect("refuses redirects to private, metadata and non-http destinations", () =>
    withServer(
      {
        "/to-metadata": redirect("http://169.254.169.254/latest/meta-data/"),
        "/to-loopback-v6": redirect("http://[::1]/"),
        "/to-private-name": redirect("http://private.example.org/"),
        "/to-file": redirect("file:///etc/passwd"),
        "/to-credentials": redirect("http://user:pw@public.example.org/"),
        "/loop": redirect("/loop"),
      },
      ({ base, research }) =>
        Effect.gen(function* () {
          expect((yield* failureOf(research.read(`${base}/to-metadata`))).reason).toBe(
            "blocked-destination",
          );
          expect((yield* failureOf(research.read(`${base}/to-loopback-v6`))).reason).toBe(
            "blocked-destination",
          );
          expect((yield* failureOf(research.read(`${base}/to-file`))).reason).toBe("invalid-input");
          expect((yield* failureOf(research.read(`${base}/to-credentials`))).reason).toBe(
            "blocked-destination",
          );
          expect((yield* failureOf(research.read(`${base}/loop`))).reason).toBe(
            "too-many-redirects",
          );
          const privateName = yield* failureOf(research.read(`${base}/to-private-name`));
          expect(privateName.reason).toBe("blocked-destination");
        }),
    ),
  );

  it.effect("checks every resolved address at connect time", () =>
    withServer({ "/": html("<p>hi</p>") }, ({ base, research, requests }) =>
      Effect.gen(function* () {
        const port = new URL(base).port;
        for (const host of ["private.example.org", "mixed.example.org", "mapped.example.org"]) {
          const failure = yield* failureOf(research.read(`http://${host}:${port}/`));
          expect(failure.reason).toBe("blocked-destination");
        }
        expect(
          (yield* failureOf(research.read(`http://nowhere.example.org:${port}/`))).reason,
        ).toBe("unresolvable-host");
        expect(requests).toEqual([]);
      }),
    ),
  );

  it.effect("rejects other ports and hostile URL forms before connecting", () =>
    withServer({}, ({ base, research, requests }) =>
      Effect.gen(function* () {
        const port = new URL(base).port;
        for (const input of [
          `http://public.example.org:${Number(port) + 1}/`,
          `http://127.0.0.1:${port}.evil/`,
          `http://user@public.example.org:${port}/`,
          `http://localhost:${port}/`,
          "http://[::ffff:7f00:1]/",
          "  ",
        ]) {
          const failure = yield* failureOf(research.read(input));
          expect(["blocked-destination", "invalid-input"]).toContain(failure.reason);
        }
        expect(requests).toEqual([]);
      }),
    ),
  );

  it.effect("bounds the bytes it reads", () =>
    withServer(
      {
        "/declared": (_, response) =>
          response
            .writeHead(200, { "content-type": "text/html", "content-length": String(50_000_000) })
            .end(),
        "/streamed": (_, response) => {
          response.writeHead(200, { "content-type": "text/html" });
          const chunk = Buffer.alloc(64 * 1024, "a");
          const write = () => {
            while (!response.destroyed && response.write(chunk)) {}
            if (!response.destroyed) response.once("drain", write);
          };
          response.on("close", () => response.destroy());
          write();
        },
      },
      ({ base, research }) =>
        Effect.gen(function* () {
          for (const path of ["/declared", "/streamed"]) {
            expect((yield* failureOf(research.read(`${base}${path}`))).reason).toBe("too-large");
          }
        }),
    ),
  );

  it.effect("fails on error statuses, binary content and empty pages", () =>
    withServer(
      {
        "/pdf": (_, response) =>
          response.writeHead(200, { "content-type": "application/pdf" }).end("%PDF-1.7"),
        "/untyped": (_, response) => response.writeHead(200).end("text"),
        "/empty": html("<script>only()</script>"),
        "/binary": html("data\0hidden", { "content-type": "text/plain" }),
        // Compressed bodies are refused rather than inflated, so no compression bomb applies.
        "/gzip": (_, response) =>
          response
            .writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" })
            .end(NodeZlib.gzipSync(Buffer.alloc(20 * 1024 * 1024))),
        "/odd-encoding": (_, response) =>
          response
            .writeHead(200, { "content-type": "text/html", "content-encoding": "zstd" })
            .end("x"),
      },
      ({ base, research }) =>
        Effect.gen(function* () {
          const missing = yield* failureOf(research.read(`${base}/missing`));
          expect(missing).toEqual({
            reason: "http-status",
            status: 404,
            message: "The server returned an error status (HTTP 404): public.example.org.",
          });
          for (const path of ["/pdf", "/untyped", "/empty", "/binary", "/gzip", "/odd-encoding"]) {
            expect((yield* failureOf(research.read(`${base}${path}`))).reason).toBe(
              "unsupported-content",
            );
          }
        }),
    ),
  );

  it.effect("times out a server that never answers and closes the connection", () =>
    Effect.gen(function* () {
      const arrived = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      yield* withServer(
        {
          "/hang": (request) => {
            request.socket.on("close", () => Deferred.doneUnsafe(closed, Effect.void));
            Deferred.doneUnsafe(arrived, Effect.void);
          },
        },
        ({ base, research }) =>
          Effect.gen(function* () {
            const fiber = yield* research.read(`${base}/hang`).pipe(Effect.flip, Effect.forkChild);
            yield* Deferred.await(arrived);
            yield* TestClock.adjust("16 seconds");
            expect((yield* Fiber.join(fiber)).reason).toBe("timeout");
            yield* Deferred.await(closed);
          }),
      );
    }),
  );
});

describe("Research.search", () => {
  const wikipedia = json({
    query: {
      pages: [
        {
          title: "History of sourdough",
          fullurl: "https://en.wikipedia.org/wiki/History_of_sourdough",
          index: 2,
          extract: "Sourdough is ancient.",
        },
        {
          title: "Sourdough",
          fullurl: "https://en.wikipedia.org/wiki/Sourdough",
          index: 1,
          extract: "Sourdough​ is a leavening agent.‮",
        },
        { title: "Evil", fullurl: "javascript:alert(1)", index: 3, extract: "x" },
        { title: "Empty", fullurl: "https://en.wikipedia.org/wiki/Empty", index: 4 },
      ],
    },
  });
  const crossref = json({
    message: {
      items: [
        {
          DOI: "10.1000/xyz123",
          title: ["Carob flour in <i>sourdough</i>"],
          abstract: '<jats:p xml:lang="en">Lactic acid &amp; yeast.</jats:p>',
          "container-title": ["Journal of Bread"],
          published: { "date-parts": [[2022, 9, 13]] },
        },
        { DOI: "10.1000/no-abstract", title: ["No abstract"] },
        { DOI: "10.1000/\ud800", title: ["Malformed"], abstract: "Should skip." },
      ],
    },
  });

  it.effect("merges ranked Wikipedia and Crossref sources with clean citations", () =>
    withServer({ "/wikipedia": wikipedia, "/crossref": crossref }, ({ research, requests }) =>
      Effect.gen(function* () {
        const sources = yield* research.search("  sourdough\n\tstarter ");
        expect(sources.map(({ url, title, text }) => ({ url, title, text }))).toEqual([
          {
            url: "https://en.wikipedia.org/wiki/Sourdough",
            title: "Sourdough (Wikipedia)",
            text: "Sourdough is a leavening agent.",
          },
          {
            url: "https://en.wikipedia.org/wiki/History_of_sourdough",
            title: "History of sourdough (Wikipedia)",
            text: "Sourdough is ancient.",
          },
          {
            url: "https://doi.org/10.1000/xyz123",
            title: "Carob flour in sourdough",
            text: "Published: Journal of Bread, 2022.\nLactic acid & yeast.",
          },
        ]);
        const queries = requests.map((request) => new URL(request.url!, "http://x").searchParams);
        expect(queries.map((query) => query.get("gsrsearch") ?? query.get("query"))).toEqual([
          "sourdough starter",
          "sourdough starter",
        ]);
      }),
    ),
  );

  it.effect(
    "drops unsafe search hits and caps results even if the provider ignores its limit",
    () =>
      withServer(
        {
          "/wikipedia": json({
            query: {
              pages: [
                {
                  title: "Signed",
                  fullurl: "https://example.org/?sig=private-value",
                  extract: "x",
                },
                {
                  title: "Secret",
                  fullurl: "https://example.org/y",
                  extract: "token: private-value",
                },
                { title: "Local", fullurl: "https://127.0.0.1/", extract: "x" },
              ],
            },
          }),
          "/crossref": json({
            message: {
              items: Array.from({ length: 7 }, (_, i) => ({
                DOI: "10.1000/" + i,
                title: ["Study"],
                abstract: "Data",
              })),
            },
          }),
        },
        ({ research }) =>
          Effect.gen(function* () {
            const sources = yield* research.search("study");
            expect(sources.map((source) => source.url)).toEqual([
              "https://doi.org/10.1000/0",
              "https://doi.org/10.1000/1",
              "https://doi.org/10.1000/2",
            ]);
          }),
      ),
  );

  it.effect("returns the sources that arrived when one provider fails", () =>
    withServer(
      {
        "/wikipedia": wikipedia,
        "/crossref": (_, response) => response.writeHead(503).end(),
      },
      ({ research }) =>
        Effect.gen(function* () {
          expect((yield* research.search("sourdough")).length).toBe(2);
        }),
    ),
  );

  it.effect("fails when every provider fails or answers malformed data", () =>
    withServer(
      {
        "/wikipedia": json({ error: { info: "private-value" } }),
        "/crossref": (_, response) =>
          response.writeHead(200, { "content-type": "application/json" }).end("{not json"),
      },
      ({ research }) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(research.search("sourdough"));
          expect(failure.reason).toBe("upstream-format");
          expect(JSON.stringify(failure)).not.toContain("private-value");
        }),
    ),
  );

  it.effect("rejects empty and oversized queries without a request", () =>
    withServer({}, ({ research, requests }) =>
      Effect.gen(function* () {
        for (const query of ["", " ​\n ", "x".repeat(Research.MAX_QUERY_CHARS + 1)]) {
          expect((yield* failureOf(research.search(query))).reason).toBe("invalid-input");
        }
        expect(requests).toEqual([]);
      }),
    ),
  );
});
