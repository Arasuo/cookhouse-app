import {
  CookhouseError,
  type CookhouseCatalog,
  type CookhouseCatalogInput,
  type CookhouseResource,
  type ProjectId,
  type ResolvedMcpServer,
  mcpServerVariableRecord,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { McpClient, McpProtocol } from "effect/ai";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import { parseCredentialDestination } from "../mcp/mcpUpstreamDestination.ts";
import { resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import * as ServerSettings from "../serverSettings.ts";
import { requireSafe } from "./safety.ts";

export class Resources extends Context.Service<
  Resources,
  {
    readonly catalog: (
      input: CookhouseCatalogInput,
    ) => Effect.Effect<CookhouseCatalog, CookhouseError>;
    readonly read: (
      projectId: ProjectId,
      resource: CookhouseResource,
    ) => Effect.Effect<string, CookhouseError>;
  }
>()("t3/cookhouse/Resources") {}

const denied = () =>
  new CookhouseError({
    message:
      "This connected document is no longer available. Check its access in Kitchen settings.",
  });
const failed = () =>
  new CookhouseError({
    message:
      "The document server did not respond as expected. Check its connection and sign-in in Settings → Tools.",
  });
const invalid = () =>
  new CookhouseError({
    message: "Use a nonempty text resource of at most 64 KB without secrets or binary data.",
  });
const isKitchenError = Schema.is(CookhouseError);
const safeError = (e: unknown) => (isKitchenError(e) ? e : failed());
const encoder = new TextEncoder();
function safe(value: string, secrets: readonly string[]) {
  try {
    requireSafe(value);
    return !secrets.some((secret) => secret.length >= 6 && value.includes(secret));
  } catch {
    return false;
  }
}
const isText = (mime: string | undefined) =>
  !mime ||
  /^(?:text\/[^;]+|application\/(?:[\w.+-]+\+)?(?:json|xml|yaml|toml|csv|javascript)|image\/svg\+xml)(?:;|$)/i.test(
    mime,
  );

interface Destination {
  server: ResolvedMcpServer;
  id: string;
  url: URL;
  projectId: ProjectId;
  gateway: boolean;
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const http = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;
  const gate = yield* Semaphore.make(2);
  const fingerprint = (...parts: string[]) =>
    digest.digestHex(
      Digest.sha256,
      encoder.encode(parts.map((part) => `${part.length}:${part}`).join("")),
    );

  const destinations = Effect.fn("Resources.destinations")(function* (projectId: ProjectId) {
    const current = yield* settings.getSettings.pipe(Effect.mapError(failed));
    const result: Destination[] = [];
    for (const server of resolveAgentTools(current, projectId).servers) {
      if (server.transport.type !== "http") continue;
      const url = parseCredentialDestination(server.transport.url);
      if (!url || url.hash || !safe(server.name, []) || server.transport.url.includes("${"))
        continue;
      const id = yield* fingerprint(
        projectId,
        server.name,
        url.href,
        server.transport.oauth?.clientId ?? "",
      );
      result.push({ server, id, url, projectId, gateway: current.mcpGatewayEnabled });
    }
    return result;
  });

  // Connect only after explicit selection. A model never supplies an address, URI,
  // header, RPC method or tool argument to an upstream server.
  const access = Effect.fn("Resources.access")(
    function* (destination: Destination, approved?: CookhouseResource) {
      const { server, id, url } = destination;
      if (server.transport.type !== "http") return yield* denied();
      const signedIn = yield* oauth.holdsToken(server);
      if (signedIn && !destination.gateway)
        return yield* new CookhouseError({
          message: "Enable the MCP gateway in Settings to use this sign-in.",
        });
      const token = signedIn ? yield* oauth.accessToken(server) : undefined;
      if (!token && (server.transport.oauth || signedIn)) {
        return yield* new CookhouseError({
          message: "Sign in to this document server in Settings → Tools.",
        });
      }
      const headers = mcpServerVariableRecord(server.transport.headers);
      if (
        server.transport.headers.some(
          (item) => (item.valueRedacted && !item.value) || item.value.includes("${"),
        )
      )
        return yield* denied();
      const secrets = [
        token ?? "",
        server.transport.oauth?.clientSecret?.value ?? "",
        ...server.transport.headers.flatMap((h) =>
          h.sensitive || /authorization|key|token|cookie/i.test(h.name)
            ? [h.value, h.value.replace(/^(?:Bearer|Basic)\s+/i, "")]
            : [],
        ),
        ...url.searchParams.values(),
      ];
      for (const key of Object.keys(headers)) {
        if (
          /^(?:host|content-length|connection|transfer-encoding|origin|referer|proxy-authorization|mcp-.*)$/i.test(
            key,
          ) ||
          (token && key.toLowerCase() === "authorization")
        )
          delete headers[key];
      }
      if (token) headers.authorization = `Bearer ${token}`;
      const client = yield* McpClient.make({
        name: "cookhouse",
        version: "1.0.0",
        timeout: "8 seconds",
        discoveryLimits: { maxItems: 200, maxPages: 5 },
      }).pipe(
        Effect.provideServiceEffect(
          McpClient.Transport,
          McpClient.http({
            protocol: McpProtocol.v2025_11_25,
            url,
            headers,
            maxMessageBytes: 512 * 1024,
          }),
        ),
      );
      const items = yield* client.listResources();
      const available: CookhouseResource[] = [];
      const selected = new Map<string, string>();
      for (const item of items) {
        if (!isText(item.mimeType) || !item.uri || item.uri.length > 4096) continue;
        const name = item.name.trim().normalize("NFC");
        if (
          !name ||
          name.length > 130 ||
          !name.isWellFormed() ||
          /[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
          name.startsWith(".") ||
          !safe(name, secrets)
        )
          continue;
        const key = yield* fingerprint(id, item.uri, name);
        if (selected.has(key)) continue;
        selected.set(key, item.uri);
        available.push({ id: key, server: id, via: server.name, name });
      }
      if (!approved) return { available };
      const uri = selected.get(approved.id);
      const item = available.find((candidate) => candidate.id === approved.id);
      if (
        !uri ||
        !item ||
        item.name !== approved.name ||
        item.via !== approved.via ||
        item.server !== approved.server
      )
        return yield* denied();
      // Discovery may have taken several seconds. Do not carry a stale connection
      // into an actual read after a project override, sign-out or credential rotation.
      const latest = (yield* destinations(destination.projectId)).find((entry) => entry.id === id);
      if (
        !latest ||
        latest.gateway !== destination.gateway ||
        !Equal.equals(latest.server.transport, server.transport) ||
        (signedIn && !(yield* oauth.holdsToken(server)))
      )
        return yield* denied();
      const { contents } = yield* client.readResource({ uri }, { timeout: "8 seconds" });
      const part = contents[0];
      if (
        contents.length !== 1 ||
        !part ||
        part.uri !== uri ||
        !("text" in part) ||
        !isText(part.mimeType)
      )
        return yield* invalid();
      const content = part.text;
      if (
        !content.trim() ||
        content.includes("\0") ||
        !content.isWellFormed() ||
        encoder.encode(content).length > 64 * 1024 ||
        !safe(content, secrets)
      )
        return yield* invalid();
      return { available, content };
    },
    Effect.scoped,
    Effect.provideService(HttpClient.HttpClient, http),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.timeout("18 seconds"),
    Effect.mapError(safeError),
    gate.withPermits(1),
  );

  const catalog = Effect.fn("Resources.catalog")(function* (input: CookhouseCatalogInput) {
    const eligible = yield* destinations(input.projectId);
    const servers = eligible.map(({ server, id, url }) => ({
      id,
      name: server.name,
      host: url.host,
    }));
    if (!input.server) return { servers, resources: [] };
    const target = eligible.find((entry) => entry.id === input.server);
    if (!target) return yield* denied();
    const { available } = yield* access(target);
    return { servers, resources: available };
  });
  const read = Effect.fn("Resources.read")(function* (
    projectId: ProjectId,
    resource: CookhouseResource,
  ) {
    const eligible = yield* destinations(projectId);
    const target = eligible.find((entry) => entry.id === resource.server);
    if (!target) return yield* denied();
    const result = yield* access(target, resource);
    if (!("content" in result) || result.content === undefined) return yield* denied();
    return result.content;
  });
  return Resources.of({ catalog, read });
});
export const layer = Layer.effect(Resources, make).pipe(Layer.provide(FetchHttpClient.layer));
