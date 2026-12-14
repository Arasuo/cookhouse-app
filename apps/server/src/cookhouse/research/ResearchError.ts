import * as Schema from "effect/Schema";

const Reason = Schema.Literals([
  "invalid-input",
  "blocked-destination",
  "unresolvable-host",
  "network",
  "timeout",
  "too-large",
  "too-many-redirects",
  "http-status",
  "unsupported-content",
  "upstream-format",
]);
export type ResearchErrorReason = typeof Reason.Type;

const REASON_MESSAGES: Record<ResearchErrorReason, string> = {
  "invalid-input": "The research request was not valid",
  "blocked-destination": "The address is not a public web destination",
  "unresolvable-host": "The host could not be resolved",
  network: "The request failed",
  timeout: "The request timed out",
  "too-large": "The response was too large",
  "too-many-redirects": "The page redirected too many times",
  "http-status": "The server returned an error status",
  "unsupported-content": "The response is not readable text",
  "upstream-format": "The source returned an unexpected response",
};

/** Attributes stay bounded: a reason, a normalized host, a status. The raw failure stays in `cause`. */
export class ResearchError extends Schema.TaggedError<ResearchError>()("ResearchError", {
  reason: Reason,
  host: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const base = REASON_MESSAGES[this.reason];
    const status = this.status === undefined ? "" : ` (HTTP ${this.status})`;
    return this.host === undefined ? `${base}${status}.` : `${base}${status}: ${this.host}.`;
  }
}

export const isResearchError = Schema.is(ResearchError);
