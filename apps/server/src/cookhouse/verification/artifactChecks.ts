import { SaxesParser } from "saxes";
import { parse as parseToml } from "smol-toml";
import { parseAllDocuments } from "yaml";

import { requireSafe } from "../safety.ts";

export interface FileReport {
  readonly checks: ReadonlyArray<string>;
  readonly problems: ReadonlyArray<string>;
}

const passed = (...checks: ReadonlyArray<string>): FileReport => ({ checks, problems: [] });
const failed = (problem: string): FileReport => ({ checks: [], problems: [problem] });
const NOTHING: FileReport = { checks: [], problems: [] };

const INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
const HOST_PATH =
  /file:\/\/\S*|(?<![\w.:/])(?:\/(?:Users|home|root|tmp|private|var|etc|opt|proc|Volumes|mnt)\/|[A-Za-z]:\\)\S*/g;

const looksSafe = (text: string) => {
  try {
    requireSafe(text);
    return true;
  } catch {
    return false;
  }
};

/** Model output and page text can hold anything; feedback keeps one short line without credentials or host paths. */
export const snippet = (text: string, limit: number) => {
  const flat = text
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(HOST_PATH, "[local path]");
  if (!looksSafe(flat)) return "[omitted: looks like a credential]";
  if (flat.length <= limit) return flat;
  const code = flat.charCodeAt(limit - 2);
  const end = code >= 0xd800 && code <= 0xdbff ? limit - 2 : limit - 1;
  return `${flat.slice(0, end)}\u2026`;
};

export const quote = (text: string, limit = 80) => JSON.stringify(snippet(text, limit));
export const selectorLabel = (selector: string) =>
  `\`${snippet(selector, 120).replaceAll("`", "'")}\``;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const ORIGIN = "http://cookhouse-artifact.localhost";
export const urlFor = (path: string) =>
  `${ORIGIN}/${path.split("/").map(encodeURIComponent).join("/")}`;

export const safeDecode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

export function deliveredPath(url: URL | null) {
  if (url?.origin !== ORIGIN) return null;
  const path = safeDecode(url.pathname.slice(1));
  return path === "" || path.endsWith("/") ? `${path}index.html` : path;
}

export const extensionOf = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
};

export const isHtml = (path: string) => ["html", "htm"].includes(extensionOf(path));

export type ScriptKind = "auto" | "module" | "commonjs";
export const scriptKind = (path: string): ScriptKind | null => {
  switch (extensionOf(path)) {
    case "js":
      return "auto";
    case "mjs":
      return "module";
    case "cjs":
      return "commonjs";
    default:
      return null;
  }
};

const SCRIPT_TAG = /<script\b([^>]*)>/gi;
const SCRIPT_TYPE = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const DATA_SCRIPT_TYPE =
  /^(?:application\/(?:ld\+)?json|importmap|speculationrules|text\/(?:template|x-template|html|plain|markdown|x-handlebars-template))$/i;

/** Static pages are judged as documents; anything that can run script is judged as an app. */
export const runsScripts = (html: string) => {
  for (const match of html.matchAll(SCRIPT_TAG)) {
    const type = SCRIPT_TYPE.exec(match[1] ?? "");
    if (!DATA_SCRIPT_TYPE.test((type?.[1] ?? type?.[2] ?? type?.[3] ?? "").trim())) return true;
  }
  return (
    /<[a-z][^>]*?\son[a-z]+\s*=/i.test(html) ||
    /\b(?:href|src|action)\s*=\s*["']?\s*javascript:/i.test(html)
  );
};

const lineAndColumn = (text: string, offset: number) => {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  return `line ${line}, column ${offset - before.lastIndexOf("\n")}`;
};

const describeValue = (value: unknown) =>
  Array.isArray(value)
    ? `an array of ${plural(value.length, "item")}`
    : value !== null && typeof value === "object"
      ? `an object with ${plural(Object.keys(value).length, "key")}`
      : value === null
        ? "null"
        : `a ${typeof value}`;

const parseJson = (text: string) => {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const position = / in JSON at position (\d+)/.exec(message);
    const reason = position
      ? `${message.slice(0, position.index)} at ${lineAndColumn(text, Number(position[1]))}`
      : message.replace(/, ".*" is not valid JSON$/s, "");
    return { error: snippet(reason, 160) };
  }
};

const json = (content: string) => {
  const parsed = parseJson(content.replace(/^\ufeff/, ""));
  return "error" in parsed
    ? failed(`is not valid JSON: ${parsed.error}.`)
    : passed(`Parses as JSON (${describeValue(parsed.value)})`);
};

const jsonLines = (content: string) => {
  const lines = content.split(/\r?\n/);
  let records = 0;
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    const parsed = parseJson(line);
    if ("error" in parsed) {
      return failed(`line ${index + 1} is not valid JSON: ${parsed.error}.`);
    }
    records += 1;
  }
  return passed(`Each of ${plural(records, "line")} parses as JSON`);
};

const parseDelimited = (text: string, delimiter: string) => {
  const rows: Array<{ readonly line: number; readonly fields: number }> = [];
  let line = 1;
  let rowLine = 1;
  let fields = 1;
  let blank = true;
  let fieldStart = true;
  let index = 0;
  const endRow = () => {
    if (!blank) rows.push({ line: rowLine, fields });
    fields = 1;
    blank = true;
    fieldStart = true;
  };
  while (index < text.length) {
    const char = text[index];
    if (char === '"' && fieldStart) {
      const openedOn = line;
      index += 1;
      for (;;) {
        if (index >= text.length) {
          return { error: `a quoted field that starts on line ${openedOn} is never closed` };
        }
        if (text[index] === '"') {
          if (text[index + 1] !== '"') break;
          index += 1;
        } else if (text[index] === "\n") {
          line += 1;
        }
        index += 1;
      }
      index += 1;
      const next = text[index];
      if (next !== undefined && next !== delimiter && next !== "\n" && next !== "\r") {
        return {
          error: `line ${line} has text after a closing quote; write quotes inside a quoted field as ""`,
        };
      }
      blank = false;
      fieldStart = false;
      continue;
    }
    if (char === delimiter) {
      fields += 1;
      blank = false;
      fieldStart = true;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
      line += 1;
      rowLine = line;
    } else {
      blank = false;
      fieldStart = false;
    }
    index += 1;
  }
  endRow();
  return { rows };
};

const delimited = (content: string, delimiter: string, label: string) => {
  const parsed = parseDelimited(content.replace(/^\ufeff/, ""), delimiter);
  if ("error" in parsed) return failed(`is not valid ${label}: ${parsed.error}.`);
  const [header, ...records] = parsed.rows;
  if (!header) return failed(`has no ${label} rows.`);
  const uneven = records.find((row) => row.fields !== header.fields);
  if (uneven) {
    return failed(
      `is not valid ${label}: line ${uneven.line} has ${plural(uneven.fields, "field")} but the header on line ${header.line} has ${header.fields}. Quote fields that contain the delimiter.`,
    );
  }
  return passed(
    `Parses as ${label}: ${plural(records.length, "data row")} with ${plural(header.fields, "column")} each`,
  );
};

const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const tableCells = (row: string) => {
  let text = row.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).length;
};

const markdown = (content: string) => {
  if (content.includes("\0") || !content.isWellFormed()) {
    return failed("contains invalid text. Use Unicode text without NUL characters.");
  }
  const lines = content.split(/\r\n|\r|\n/);
  const problems: Array<string> = [];
  let fence: { readonly marker: string; readonly line: number } | null = null;
  let blocks = 0;
  let tables = 0;
  let previous = "";
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const run = marker?.[1] ?? "";
    const info = marker?.[2] ?? "";
    if (fence) {
      if (run[0] === fence.marker[0] && run.length >= fence.marker.length && info.trim() === "") {
        fence = null;
      }
      continue;
    }
    if (run !== "" && !(run.startsWith("`") && info.includes("`"))) {
      fence = { marker: run, line: index + 1 };
      blocks += 1;
      continue;
    }
    if (line.includes("|") && previous.includes("|") && TABLE_DIVIDER.test(line)) {
      const header = tableCells(previous);
      const divider = tableCells(line);
      if (header === divider) {
        tables += 1;
      } else {
        problems.push(
          `the table on line ${index} will not render: its header row has ${plural(header, "cell")} but the divider row below it has ${divider}.`,
        );
      }
    }
    previous = line;
  }
  if (fence) {
    problems.push(
      `the code fence opened on line ${fence.line} is never closed, so the rest of the file renders as code.`,
    );
  }
  const checks = [
    "Nonempty Unicode Markdown without NUL characters",
    ...(blocks > 0 ? [`Code fences are closed (${blocks})`] : []),
    ...(tables > 0 ? [`Tables have matching header and divider rows (${tables})`] : []),
  ];
  return problems.length > 0 ? { checks: [], problems } : passed(...checks);
};

const yaml = (content: string) => {
  const documents = parseAllDocuments(content);
  const list = Array.isArray(documents) ? documents : [];
  const error = list.flatMap((document) => document.errors)[0];
  if (error) {
    return failed(
      `is not valid YAML: ${snippet((error.message.split("\n", 1)[0] ?? "").replace(/:$/, ""), 160)}.`,
    );
  }
  return passed(`Parses as YAML (${plural(list.length, "document")})`);
};

const toml = (content: string) => {
  try {
    parseToml(content);
    return passed("Parses as TOML");
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n", 1)[0] : "";
    const reason = (message ?? "").replace(/^Invalid TOML document: /, "");
    const where =
      error !== null && typeof error === "object" && "line" in error && "column" in error
        ? ` at line ${Number(error.line)}, column ${Number(error.column)}`
        : "";
    return failed(`is not valid TOML: ${snippet(reason, 120)}${where}.`);
  }
};

const xml = (content: string, svg: boolean) => {
  const parser = new SaxesParser();
  let error: string | undefined;
  let root: string | undefined;
  parser.on("error", (failure) => {
    error ??= failure.message;
  });
  parser.on("opentag", (tag) => {
    root ??= tag.name;
  });
  parser.write(content).close();
  const label = svg ? "SVG" : "XML";
  if (error !== undefined) {
    const position = /^(\d+):(\d+): (.*)$/s.exec(error);
    const reason = position
      ? `${position[3]?.replace(/\.$/, "")} at line ${position[1]}, column ${position[2]}`
      : error;
    return failed(`is not well-formed ${label}: ${snippet(reason, 160)}.`);
  }
  if (svg && root?.replace(/^.*:/, "") !== "svg") {
    return failed(`is not an SVG image: its root element is <${snippet(root ?? "", 40)}>.`);
  }
  return passed(`Well-formed ${label} (root <${snippet(root ?? "", 40)}>)`);
};

const css = (content: string) => {
  const opened: Array<number> = [];
  let blocks = 0;
  let line = 1;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (char === "\n") {
      line += 1;
    } else if (char === "\\") {
      index += 1;
    } else if (char === "/" && content[index + 1] === "*") {
      const end = content.indexOf("*/", index + 2);
      if (end === -1) return failed(`has a comment opened on line ${line} that is never closed.`);
      line += content.slice(index, end).split("\n").length - 1;
      index = end + 1;
    } else if (char === '"' || char === "'") {
      const startLine = line;
      index += 1;
      while (index < content.length && content[index] !== char) {
        if (content[index] === "\n") {
          return failed(`has a string opened on line ${startLine} that is never closed.`);
        }
        if (content[index] === "\\") index += 1;
        index += 1;
      }
      if (index >= content.length) {
        return failed(`has a string opened on line ${startLine} that is never closed.`);
      }
    } else if (char === "{") {
      opened.push(line);
      blocks += 1;
    } else if (char === "}" && opened.pop() === undefined) {
      return failed(`has a } on line ${line} without a matching {.`);
    }
  }
  const unclosed = opened.at(-1);
  return unclosed === undefined
    ? passed(`Braces, strings and comments are balanced (${plural(blocks, "block")})`)
    : failed(`has a { opened on line ${unclosed} that is never closed.`);
};

/** Deterministic checks for text artifacts. These parse data only; nothing here runs generated code. */
export const checkText = (path: string, content: string): FileReport => {
  if (content.trim() === "") return failed("is empty; deliver its full contents.");
  const extension = extensionOf(path);
  switch (extension) {
    case "txt":
    case "text":
      return content.includes("\0") || !content.isWellFormed()
        ? failed("contains invalid text. Use Unicode text without NUL characters.")
        : passed("Nonempty Unicode text without NUL characters");
    case "json":
    case "webmanifest":
    case "geojson":
      return json(content);
    case "jsonl":
    case "ndjson":
      return jsonLines(content);
    case "csv":
      return delimited(content, ",", "CSV");
    case "tsv":
      return delimited(content, "\t", "TSV");
    case "md":
    case "markdown":
      return markdown(content);
    case "yaml":
    case "yml":
      return yaml(content);
    case "toml":
      return toml(content);
    case "xml":
    case "svg":
      return xml(content, extension === "svg");
    case "css":
      return css(content);
    default:
      return NOTHING;
  }
};
