// Pure text extraction for untrusted markup. The output is plain text for evidence, never markup
// to render, so the goal is readable text without hidden or executable content. Every pattern is
// linear: tag bodies use [^<>] so an unclosed "<" cannot make a scan restart over the document.

const DROPPED_ELEMENTS =
  "script|style|noscript|template|svg|math|iframe|frame|frameset|object|embed|canvas|audio|video|picture|head|nav|footer|aside|form|button|select|textarea|dialog|menu";
const DROPPED = new RegExp(`<(${DROPPED_ELEMENTS})\\b[^<>]*>[\\s\\S]*?(?:<\\/\\1\\s*>|$)`, "gi");
const BLOCK_TAG =
  /<\/?(?:[a-z]+:)?(?:p|sec|title|div|br|hr|li|ul|ol|dl|dt|dd|h[1-6]|tr|table|thead|tbody|section|article|main|header|blockquote|pre|figure|figcaption|caption|address|details|summary)\b[^<>]*>/gi;
const CELL_TAG = /<\/?(?:td|th)\b[^<>]*>/gi;
const ANY_TAG = /<\/?[a-z!?][^<>]*>/gi;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: String.fromCodePoint(0x2014),
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  times: "×",
  minus: "−",
  plusmn: "±",
  micro: "µ",
  para: "¶",
  sect: "§",
  eacute: "é",
  egrave: "è",
  aacute: "á",
  agrave: "à",
  ouml: "ö",
  uuml: "ü",
  auml: "ä",
  ccedil: "ç",
  ntilde: "ñ",
};

const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi, (match, body: string) => {
    if (body.startsWith("#")) {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      // Out-of-range, surrogate and control code points decode to nothing.
      if (
        !Number.isInteger(code) ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff) ||
        (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
        (code >= 0x7f && code < 0xa0)
      ) {
        return "";
      }
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });

/**
 * Removes characters that hide or reorder text: C0/C1 controls (keeping tab and newline),
 * bidi overrides and isolates, zero-width and invisible formatting characters, tag characters
 * and private-use code points.
 */
const INVISIBLE =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\ue000-\uf8ff]|[\udb40][\udc00-\udc7f]|[\udb80-\udbff][\udc00-\udfff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const visibleText = (text: string) =>
  text.normalize("NFC").replace(/\r\n?/g, "\n").replace(INVISIBLE, "");

const excerpt = (text: string, maxChars: number, notice: string) =>
  text.length <= maxChars
    ? text
    : notice + text.slice(0, maxChars - notice.length - 1).replace(/[\ud800-\udbff]$/, "") + "…";

export const plainText = (text: string, maxChars: number, tabular: boolean) => {
  const clean = visibleText(text);
  return excerpt(tabular ? clean : clean.replace(/\n{3,}/g, "\n\n"), maxChars, "");
};

// Validate the entire document, then copy tokens so exact decimals and large IDs survive.
// Decode strings before filtering invisible characters and checking for credentials.
export const jsonText = (raw: string, maxChars: number) => {
  JSON.parse(raw);
  let text = "";
  for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"|[^\s"]+/g)) {
    text += token.startsWith('"') ? JSON.stringify(visibleText(JSON.parse(token))) : token;
    if (text.length > maxChars) break;
  }
  return excerpt(text, maxChars, "[Truncated JSON excerpt]\n");
};

/** Normalizes untrusted text: NFC, no invisible characters, collapsed spacing, bounded length. */
export const cleanText = (text: string, maxChars: number): string => {
  const cleaned = visibleText(text)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  const cut = cleaned.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  // Avoid ending on half a surrogate pair or half a word when a boundary is near.
  const end = lastSpace > Math.max(0, maxChars - 200) ? lastSpace : cut.length;
  return `${cut
    .slice(0, end)
    .replace(/[\ud800-\udbff]$/, "")
    .trimEnd()}…`;
};

// Two separate scans rather than one lazy regex, so many unclosed openers stay linear.
const innerOf = (html: string, tag: string) => {
  const open = new RegExp(`<${tag}\\b[^<>]*>`, "i").exec(html);
  if (open === null) return undefined;
  const close = new RegExp(`</${tag}\\b`, "gi");
  close.lastIndex = open.index + open[0].length;
  const end = close.exec(html);
  return end === null ? undefined : html.slice(open.index + open[0].length, end.index);
};

const metaContent = (html: string, property: string) => {
  for (const tag of html.match(/<meta\b[^<>]*>/gi) ?? []) {
    if (!new RegExp(`(?:property|name)\\s*=\\s*["']?${property}["'\\s/>]`, "i").test(tag)) continue;
    const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (content) return content[1] ?? content[2];
  }
  return undefined;
};

/** Text of a markup fragment, such as a JATS abstract or an HTML snippet. */
export const markupToText = (markup: string, maxChars: number): string =>
  cleanText(
    decodeEntities(
      markup
        .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
        .replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, " ")
        .replace(DROPPED, " ")
        .replace(BLOCK_TAG, "\n")
        .replace(CELL_TAG, " ")
        .replace(ANY_TAG, ""),
      // A lone "<" or ">" left by malformed markup stays as text; nothing here renders it.
    ),
    maxChars,
  );

export const MAX_TITLE_CHARS = 300;

/** Title and main readable text of an HTML document. */
export const htmlToDocument = (
  html: string,
  maxChars: number,
): { readonly title: string; readonly text: string } => {
  const rawTitle = metaContent(html, "og:title") ?? innerOf(html, "title") ?? "";
  const title = markupToText(rawTitle, MAX_TITLE_CHARS).replace(/\s+/g, " ");
  const withoutComments = html.replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  // Prefer the page's own content region when it holds a meaningful share of the text.
  const body = innerOf(withoutComments, "body") ?? withoutComments;
  const candidates = [innerOf(body, "article"), innerOf(body, "main")];
  for (const candidate of candidates) {
    if (candidate === undefined) continue;
    const text = markupToText(candidate, maxChars);
    if (text.length >= 400) return { title, text };
  }
  return { title, text: markupToText(body, maxChars) };
};
