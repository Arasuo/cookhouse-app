// oxlint-disable-next-line effecttsgo/node-builtin-import -- an independent loopback server checks the actual MCP HTTP transport.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Resources from "./Resources.ts";

const projectId = ProjectId.make("events");
const uri = "docs://club/private?revision=24";
const scope = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{
        url: string;
        server: NodeHttp.Server;
        requests: string[];
        state: { mode: string; text: string; listed: string; bearer: string };
      }>((resolve) => {
        const requests: string[] = [];
        const state = {
          mode: "normal",
          text: "city,total\nSouth,22",
          listed: uri,
          bearer: "Bearer test-session-value",
        };
        const server = NodeHttp.createServer((req, res) => {
          let body = "";
          req.on("data", (data) => (body += data));
          req.on("end", () => {
            if (req.url !== "/documents?key=fixture-private") {
              requests.push("unexpected-target");
              res.writeHead(400).end();
              return;
            }
            if (
              req.headers.authorization !== state.bearer ||
              req.headers["x-app"] !== "fixture-connection" ||
              req.headers.traceparent
            ) {
              requests.push("wrong-headers");
              res.writeHead(401).end();
              return;
            }
            if (req.method === "DELETE") {
              res.writeHead(204).end();
              return;
            }
            const call = JSON.parse(body) as {
              method: string;
              id?: number;
              params?: { uri?: string };
            };
            requests.push(call.method);
            if (state.mode === "redirect") {
              res.writeHead(307, { location: "/unexpected" }).end();
              return;
            }
            if (call.id === undefined) {
              res.writeHead(202).end();
              return;
            }
            let result: unknown;
            switch (call.method) {
              case "initialize":
                result = {
                  protocolVersion: "2025-11-25",
                  capabilities: { resources: {}, tools: {} },
                  serverInfo: { name: "files", version: "1.0.0" },
                };
                break;
              case "resources/list":
                result = {
                  resources: [
                    { name: "visitors.csv", uri: state.listed, mimeType: "text/csv" },
                    { name: "image.png", uri: "docs://picture", mimeType: "image/png" },
                    { name: "fixture-connection", uri: "docs://unsafe", mimeType: "text/plain" },
                    { name: "secret/notes", uri: "docs://hidden", mimeType: "text/plain" },
                  ],
                };
                break;
              case "resources/read": {
                if (call.params?.uri !== uri) requests.push("unexpected-resource");
                const part = {
                  uri: state.mode === "wrong-uri" ? "docs://unrelated" : uri,
                  text: state.text,
                  mimeType: "text/csv",
                };
                result = { contents: state.mode === "multiple" ? [part, part] : [part] };
                break;
              }
              default:
                res.writeHead(400).end();
                return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: call.id, jsonrpc: "2.0", result }));
          });
        });
        server.listen(0, "127.0.0.1", () => {
          const { port } = server.address() as { port: number };
          resolve({
            url: `http://127.0.0.1:${port}/documents?key=fixture-private`,
            requests,
            state,
            server,
          });
        });
      }),
  ),
  ({ server }) =>
    Effect.sync(() => {
      server.close();
      server.closeAllConnections();
    }),
);
const services = (url: string, signedIn = true, gateway = true) =>
  Resources.layer.pipe(
    Layer.provideMerge(
      ServerSettings.layerTest({
        mcpGatewayEnabled: gateway,
        mcpServers: {
          club: {
            enabled: true,
            transport: {
              type: "http",
              url,
              headers: [
                { name: "Authorization", value: "Bearer static-header", sensitive: true },
                { name: "X-App", value: "fixture-connection", sensitive: true },
              ],
            },
          },
          off: { enabled: false, transport: { type: "http", url } },
          unsafe: {
            enabled: true,
            transport: { type: "http", url: "http://private.example/data" },
          },
          local: { enabled: true, transport: { type: "stdio", command: "noop" } },
        },
      }),
    ),
    Layer.provide(
      Layer.succeed(
        McpClientOAuth.McpClientOAuth,
        McpClientOAuth.McpClientOAuth.of({
          holdsToken: () => Effect.succeed(signedIn),
          accessToken: () =>
            signedIn ? Effect.succeed("test-session-value") : Effect.die("No OAuth access"),
          start: () => Effect.die("Cannot enroll an account"),
          complete: () => Effect.die("Cannot enroll an account"),
          signOut: () => Effect.die("Cannot change sign-in"),
          status: () => Effect.die("Cannot probe a server"),
        }),
      ),
    ),
    Layer.provide(NodeCrypto.layer),
  );
it.effect(
  "discovers only enabled server labels locally, then lists and reads exactly one approved resource",
  () =>
    Effect.gen(function* () {
      const { url, requests, state } = yield* scope;
      yield* Effect.gen(function* () {
        const api = yield* Resources.Resources;
        const settings = yield* ServerSettings.ServerSettingsService;
        const found = yield* api.catalog({ projectId });
        expect(found.servers.map((item) => item.name)).toEqual(["club"]);
        expect(requests).toEqual([]);
        const server = found.servers[0]!.id;
        const listing = yield* api.catalog({ projectId, server });
        expect(listing.resources.map((item) => item.name)).toEqual(["visitors.csv"]);
        expect(JSON.stringify(listing)).not.toMatch(
          /fixture|docs:|session-value|private|static-header/,
        );
        const approved = listing.resources[0]!;
        expect(requests).toEqual(["initialize", "notifications/initialized", "resources/list"]);
        expect(yield* api.read(projectId, approved)).toBe(state.text);
        expect(requests.at(-1)).toBe("resources/read");
        const count = requests.length;
        yield* Effect.flip(api.read(ProjectId.make("other"), approved));
        expect(requests).toHaveLength(count);
        yield* Effect.flip(api.read(projectId, { ...approved, name: "another.csv" }));
        state.listed = "docs://changed";
        yield* Effect.flip(api.read(projectId, approved));
        expect(requests.filter((method) => method === "resources/read")).toHaveLength(1);
        yield* settings.updateProjectMcpServer(projectId, "club", { enabled: false });
        expect((yield* api.catalog({ projectId })).servers).toHaveLength(0);
        yield* Effect.flip(api.read(projectId, approved));
        expect(requests).not.toContain("tools/call");
        expect(requests).not.toContain("unexpected-resource");
      }).pipe(Effect.provide(services(url)));
    }).pipe(Effect.scoped),
);

it.effect(
  "rejects unexpected bodies, secret echoes, redirects and oversized responses without logging data",
  () =>
    Effect.gen(function* () {
      const { url, requests, state } = yield* scope;
      state.bearer = "Bearer static-header";
      yield* Effect.gen(function* () {
        const api = yield* Resources.Resources;
        const server = (yield* api.catalog({ projectId })).servers[0]!.id;
        const approved = (yield* api.catalog({ projectId, server })).resources[0]!;
        for (const text of [
          "",
          "fixture-connection",
          "static-header",
          "fixture-private",
          "password=abcdxyz",
          "abc\0xyz",
          "x".repeat(65537),
          "x".repeat(525000),
        ]) {
          state.text = text;
          const error = yield* Effect.flip(api.read(projectId, approved));
          expect(error.message).not.toMatch(/fixture|static-header|abcdxyz|docs:|private/);
        }
        state.text = "ok";
        for (const mode of ["multiple", "wrong-uri", "redirect"]) {
          state.mode = mode;
          yield* Effect.flip(api.read(projectId, approved));
        }
        expect(requests).not.toContain("unexpected-target");
      }).pipe(Effect.provide(services(url, false, false)));
    }).pipe(Effect.scoped),
);
it.effect("does not use a T3 sign-in with the gateway turned off", () =>
  Effect.gen(function* () {
    const { url, requests } = yield* scope;
    yield* Effect.gen(function* () {
      const api = yield* Resources.Resources;
      const server = (yield* api.catalog({ projectId })).servers[0]!.id;
      expect((yield* Effect.flip(api.catalog({ projectId, server }))).message).toContain("gateway");
      expect(requests).toEqual([]);
    }).pipe(Effect.provide(services(url, true, false)));
  }).pipe(Effect.scoped),
);
