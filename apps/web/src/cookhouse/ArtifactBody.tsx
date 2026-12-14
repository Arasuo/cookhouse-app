import { filePreviewDelimiter } from "@t3tools/shared/delimitedPreview";
import DOMPurify from "dompurify";
import { T } from "gt-react";
import { DelimitedTablePreview } from "~/components/files/DelimitedTablePreview";

import { DocumentBody } from "./DocumentBody";

// An opaque, inert document. Keep styles for layout but block all network access,
// navigation, embedded documents, form targets and script execution.
function staticDocument(source: string) {
  const template = document.createElement("template");
  template.innerHTML = source;
  const safe = DOMPurify.sanitize(template.content, {
    FORCE_BODY: true,
    FORBID_TAGS: [
      "base",
      "meta",
      "link",
      "frame",
      "iframe",
      "object",
      "embed",
      "portal",
      "template",
      "foreignObject",
      "animate",
      "animateTransform",
      "set",
      "audio",
      "video",
    ],
    FORBID_ATTR: [
      "action",
      "formaction",
      "src",
      "srcset",
      "srcdoc",
      "href",
      "xlink:href",
      "ping",
      "poster",
      "autofocus",
      "download",
    ],
    ALLOW_DATA_ATTR: false,
  });
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'";
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><meta charset="utf-8"></head><body inert>${safe}</body></html>`;
}

export function hasPreview(path: string) {
  return /\.(?:md|markdown|html?|svg|csv|tsv)$/i.test(path);
}

export function ArtifactBody({
  path,
  content,
  source,
}: {
  path: string;
  content: string;
  source: boolean;
}) {
  if (!source) {
    const delimiter = filePreviewDelimiter({ name: path });
    if (delimiter)
      return (
        <DelimitedTablePreview name={path} text={content} delimiter={delimiter} truncated={false} />
      );
    if (/\.(?:md|markdown)$/i.test(path)) return <DocumentBody text={content} />;
    if (/\.(?:html?|svg)$/i.test(path)) {
      return (
        <div className="flex h-full flex-col">
          <p className="border-b px-5 py-2 text-xs text-muted-foreground">
            <T>
              Static preview. Scripts and connections are disabled. Review the source before opening
              a downloaded file.
            </T>
          </p>
          <iframe
            title={path}
            sandbox=""
            referrerPolicy="no-referrer"
            className="min-h-40 w-full flex-1 border-0 bg-white"
            srcDoc={staticDocument(content)}
          />
        </div>
      );
    }
  }
  return (
    <pre className="select-text p-5 font-mono text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
      {content}
    </pre>
  );
}
