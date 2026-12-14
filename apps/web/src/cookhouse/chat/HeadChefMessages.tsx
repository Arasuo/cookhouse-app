import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ChatAttachment, ScopedThreadRef } from "@t3tools/contracts";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useStore } from "zustand";
import { useAssetUrls } from "~/assets/assetUrls";
import { type ChatFileAttachment, isImageAttachment } from "~/types";
import {
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "~/components/chat/ExpandedImagePreview";
import { GuestMessageAttachments } from "~/components/chat/GuestMessageAttachments";
import { HtmlRenderFrame } from "~/components/chat/HtmlRenderFrame";
import ChatMarkdown from "~/components/ChatMarkdown";
import { closeThreadFindIn, threadFindStoreOf } from "~/components/chat/threadFindStore";
import { Input } from "~/components/ui/input";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { useThreadProjection } from "~/state/entities";
import { KitchenButton, KitchenDialog } from "../ui/KitchenControls";
import styles from "./ChefBoard.module.css";
import { ideaFilter } from "./kitchenProgress";

export interface MessageActions {
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onFileOpen: (attachment: ChatFileAttachment) => void;
}

interface Letter {
  id: string;
  fromChef: boolean;
  text: string;
  files?: readonly ChatAttachment[] | undefined;
  preview?: HtmlRenderReference;
}

export function HeadChefMessages({
  parent,
  cwd,
  finding,
  startingIdea,
  actions,
  close,
}: {
  parent: ScopedThreadRef;
  cwd: string | undefined;
  finding: boolean;
  startingIdea: string | null;
  actions: MessageActions;
  close: () => void;
}) {
  const gt = useGT();
  const thread = useThreadProjection(parent);
  const initial = useStore(threadFindStoreOf(useOwnerWindow()), (state) => state.query);
  const [query, setQuery] = useState(finding ? initial : "");
  const [limit, setLimit] = useState(8);
  const entries: Letter[] = [];
  const isIdea = ideaFilter(thread?.projection ?? null);
  for (const row of thread?.projection.visibleTurnItems ?? []) {
    const { item, visibility } = row;
    if (visibility === "inherited") continue;
    if (item.type === "user_message" && isIdea(row)) {
      const text = item.context?.guest?.text ?? item.text;
      entries.push({
        id: item.id,
        fromChef: false,
        text: isAttachmentOnlyBootstrapPrompt(text) ? "" : text,
        files: item.attachments,
      });
    } else if (
      item.type === "assistant_message" &&
      item.phase !== "commentary" &&
      (item.text.trim() || item.attachments?.length)
    ) {
      entries.push({ id: item.id, fromChef: true, text: item.text, files: item.attachments });
    } else if (item.type === "dynamic_tool" && item.status === "completed") {
      const preview = htmlRenderFromToolItem(item);
      const text = sentMessageFromToolItem(item);
      if (preview) entries.push({ id: item.id, fromChef: true, text: preview.title, preview });
      else if (text) entries.push({ id: item.id, fromChef: true, text });
    } else if (item.type === "proposed_plan") {
      entries.push({ id: item.id, fromChef: true, text: item.markdown });
    }
  }
  if (startingIdea && entries.at(-1)?.text !== startingIdea) {
    entries.push({ id: "starting", fromChef: false, text: startingIdea });
  }
  const match = query.trim().toLocaleLowerCase();
  const filtered = match
    ? entries.filter((entry) => entry.text.toLocaleLowerCase().includes(match))
    : entries;
  const visible = filtered.slice(-limit).reverse();
  const images = visible.flatMap(({ files }) => files ?? []).filter(isImageAttachment);
  const urls = useAssetUrls(
    parent.environmentId,
    images.map((image) => ({ _tag: "attachment" as const, attachmentId: image.id })),
  );
  const previews = images.map((image, index) => ({ ...image, previewUrl: urls[index] ?? "" }));
  const dismiss = () => {
    if (finding) closeThreadFindIn(scopedThreadKey(parent));
    close();
  };
  const expand = (preview: ExpandedImagePreview) => {
    dismiss();
    actions.onImageExpand(preview);
  };
  return (
    <KitchenDialog title={gt`Head chef`} close={dismiss}>
      <div className={styles.letters}>
        <Input
          type="search"
          aria-label={gt`Search messages`}
          placeholder={gt`Search messages`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {filtered.length === 0 ? <p>{match ? gt`No results` : gt`No messages yet`}</p> : null}
        {visible.map(({ fromChef, text, id, files, preview }) => (
          <article key={id} data-from-chef={fromChef}>
            <strong>{fromChef ? gt`Head chef` : gt`You`}</strong>
            {files?.length ? (
              <GuestMessageAttachments
                attachments={files}
                imageUrl={(file) => previews.find((image) => image.id === file.id)?.previewUrl}
                onOpenImage={(file) => {
                  const image = buildExpandedImagePreview(previews, file.id);
                  if (image) expand(image);
                }}
                onOpenFile={(file) => {
                  dismiss();
                  actions.onFileOpen(file);
                }}
              />
            ) : null}
            {preview ? (
              <HtmlRenderFrame
                environmentId={parent.environmentId}
                htmlRender={preview}
                threadRef={parent}
              />
            ) : fromChef ? (
              <ChatMarkdown
                onImageExpand={expand}
                text={text}
                threadRef={parent}
                environmentId={parent.environmentId}
                cwd={cwd}
              />
            ) : (
              <p className="whitespace-pre-wrap" dir="auto">
                {text}
              </p>
            )}
          </article>
        ))}
        {filtered.length > limit && (
          <KitchenButton kind="secondary" onClick={() => setLimit(limit + 8)}>
            <T>Show more</T>
          </KitchenButton>
        )}
      </div>
    </KitchenDialog>
  );
}
