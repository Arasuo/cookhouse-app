import type { AssetResource, ScopedThreadRef } from "@t3tools/contracts";
import { classifyMarkdownImageSource } from "@t3tools/shared/markdownLinks";
import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import { resolveViewedImageAsset } from "@t3tools/client-runtime/work-log/presentation";
import { useGT } from "gt-react";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { ImagesIcon } from "lucide-react";
import { useState } from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { HtmlRenderFrame } from "~/components/chat/HtmlRenderFrame";
import { KitchenButton, KitchenDialog } from "../ui/KitchenControls";
import { ChatMarkdownAssetImage } from "~/components/chat/ChatMarkdownMedia";
import { useThreadProjection } from "~/state/entities";
import { isImageAttachment } from "~/types";
import type { MessageActions } from "./HeadChefMessages";
import styles from "./KitchenGallery.module.css";

type Frame = {
  resource: Extract<AssetResource, { _tag: "attachment" | "media-file" }>;
  caption: string;
};

const words = new Intl.Segmenter(undefined, { granularity: "word" });
function caption(value: string, fallback: string) {
  const text = value.trim().replace(/\s+/g, " ");
  let count = 0;
  for (const part of words.segment(text)) {
    if (part.isWordLike && ++count === 5) return text.slice(0, part.index + part.segment.length);
  }
  return count ? text : fallback;
}

function fileLabel(path: string) {
  return (path.split(/[\\/]/).at(-1) ?? "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
}

type Picture = { url: string; alt: string };
const parsed = new WeakMap<object, Picture[]>();
function pictures(item: object, text: string) {
  const cached = parsed.get(item);
  if (cached) return cached;
  const list: Picture[] = [];
  if (text.includes("![")) {
    const root = parseMarkdownWithMath(text);
    function visit(node: typeof root | (typeof root.children)[number]) {
      if (node.type === "image") list.push({ url: node.url, alt: node.alt ?? "" });
      else if ("children" in node) node.children.forEach(visit);
    }
    visit(root);
  }
  parsed.set(item, list);
  return list;
}

export function KitchenGallery({
  parent,
  cwd,
  actions,
  preview,
}: {
  parent: ScopedThreadRef | null;
  cwd: string | undefined;
  actions: MessageActions;
  preview: HtmlRenderReference | undefined;
}) {
  const thread = useThreadProjection(parent);
  if (!parent) return null;
  const frames = new Map<string, Frame>();
  const rows = thread?.projection.visibleTurnItems ?? [];
  const removed = new Set<string>();
  for (let i = rows.length - 1; i >= 0 && frames.size < 6; i--) {
    const { item, visibility } = rows[i]!;
    if (visibility === "inherited" || item.status !== "completed") continue;
    if (item.type === "file_change") {
      for (const change of item.changes ?? []) {
        if (mediaKindFromPath(change.path) !== "image") continue;
        const asset = resolveViewedImageAsset(change.path, {
          threadId: parent.threadId,
          workspaceRoot: cwd,
        });
        if (!asset) continue;
        const path = asset.resource.path;
        if (/delete|remove/i.test(change.operation)) removed.add(path);
        else if (
          !removed.has(path) &&
          !frames.has(path) &&
          /^(add|create|new)$/i.test(change.operation)
        ) {
          frames.set(path, { resource: asset.resource, caption: fileLabel(path) });
        }
      }
      continue;
    }
    if (item.type !== "assistant_message" && item.type !== "subagent") continue;
    if (item.type === "assistant_message") {
      for (const file of item.attachments ?? []) {
        if (isImageAttachment(file) && !frames.has(file.id))
          frames.set(file.id, {
            resource: { _tag: "attachment", attachmentId: file.id },
            caption: fileLabel(file.name),
          });
      }
    }
    const body = item.type === "subagent" ? item.result : item.text;
    if (!body) continue;
    for (const picture of pictures(item, body)) {
      const image = classifyMarkdownImageSource(picture.url, cwd);
      if (
        image._tag !== "WorkspaceFile" ||
        mediaKindFromPath(image.path) !== "image" ||
        removed.has(image.path) ||
        frames.has(image.path)
      )
        continue;
      frames.set(image.path, {
        resource: {
          _tag: "media-file",
          threadId: parent.threadId,
          path: image.path,
          ...(image.relative ? { hostOnly: true as const } : {}),
        },
        caption: picture.alt.trim() || fileLabel(image.path),
      });
    }
  }
  if (!frames.size && !preview) return null;
  return (
    <GalleryButton
      parent={parent}
      frames={[...frames].slice(0, 6)}
      cwd={cwd}
      actions={actions}
      preview={preview}
    />
  );
}

function GalleryButton({
  parent,
  frames,
  cwd,
  actions,
  preview,
}: {
  parent: ScopedThreadRef;
  frames: [string, Frame][];
  cwd: string | undefined;
  actions: MessageActions;
  preview: HtmlRenderReference | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const thumbnail = useAssetUrlState(parent.environmentId, frames[0]?.[1].resource ?? null);
  const title = gt`Preview`;
  return (
    <>
      <KitchenButton
        kind="secondary"
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {thumbnail._tag === "Success" && thumbnail.url !== failed ? (
          <img
            className={styles.thumbnail}
            src={thumbnail.url}
            alt=""
            onError={() => setFailed(thumbnail.url)}
          />
        ) : (
          <ImagesIcon aria-hidden />
        )}
        <span className={styles.label}>{title}</span>
        {frames.length + (preview ? 1 : 0)}
      </KitchenButton>
      {open && (
        <KitchenDialog
          wide={Boolean(preview) || frames.length > 1}
          title={title}
          close={() => setOpen(false)}
        >
          {preview && (
            <HtmlRenderFrame
              key={preview.attachmentId}
              environmentId={parent.environmentId}
              threadRef={parent}
              htmlRender={preview}
            />
          )}
          {frames.length > 0 && (
            <div className={styles.gallery} data-image-gallery="">
              {frames.map(([key, frame]) => {
                const label = caption(frame.caption, title);
                return (
                  <figure key={key}>
                    <div>
                      <ChatMarkdownAssetImage
                        resource={frame.resource}
                        environmentId={parent.environmentId}
                        workspaceRoot={cwd}
                        alt={label}
                        framed={false}
                        maxHeightRem={20}
                        onImageExpand={(image) => {
                          setOpen(false);
                          actions.onImageExpand(image);
                        }}
                      />
                    </div>
                    <figcaption dir="auto">{label}</figcaption>
                  </figure>
                );
              })}
            </div>
          )}
        </KitchenDialog>
      )}
    </>
  );
}
