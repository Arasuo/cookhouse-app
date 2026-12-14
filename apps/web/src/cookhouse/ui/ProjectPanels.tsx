import type { CookhouseMemory, CookhouseSnapshot } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, FolderIcon, PencilIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { KitchenButton, Problem, Stamp, Status, type Send, useSubmission } from "./KitchenControls";
import type { KitchenWorkspaceProps } from "./KitchenWorkspace";
import { currentNotes } from "./kitchen.logic";
import styles from "./kitchen.module.css";

export function Projects({
  projectId,
  projects,
  onProject,
}: Pick<KitchenWorkspaceProps, "projectId" | "projects" | "onProject">) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const matching = projects.filter(({ name }) =>
    name.toLowerCase().includes(filter.toLowerCase().trim()),
  );
  return (
    <>
      <KitchenButton kind="primary" onClick={() => onProject(null)}>
        <PlusIcon aria-hidden="true" />
        <T>New kitchen</T>
      </KitchenButton>
      {projects.length > 6 && (
        <Input
          nativeInput
          type="search"
          aria-label={gt`Find a project`}
          placeholder={gt`Find a project`}
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
      )}
      {matching.length ? (
        <div className={styles.list}>
          {matching.map(({ id, name }) => (
            <KitchenButton
              key={id}
              kind="row"
              aria-current={projectId === id}
              onClick={() => onProject(id)}
            >
              <FolderIcon aria-hidden="true" />
              <span className="min-w-0 flex-1">{name}</span>
              {projectId === id && <CheckIcon aria-hidden="true" />}
            </KitchenButton>
          ))}
        </div>
      ) : (
        <p className={styles.hint}>
          {projects.length ? (
            <T>No matching projects.</T>
          ) : (
            <T>Your first idea will start a new project.</T>
          )}
        </p>
      )}
    </>
  );
}

export function History({
  snapshot,
  onHistory,
  onSwitch,
}: Pick<KitchenWorkspaceProps, "snapshot" | "onHistory"> & { onSwitch: () => void }) {
  if (!snapshot?.history.length) {
    return (
      <>
        <p className={styles.hint}>
          <T>Your ideas and their results will appear here. Each project keeps its own history.</T>
        </p>
        <KitchenButton kind="secondary" onClick={onSwitch}>
          <T>Switch projects</T>
        </KitchenButton>
      </>
    );
  }
  return (
    <div className={styles.list}>
      {snapshot.history.map((entry, index) => (
        <KitchenButton
          key={entry.id}
          kind="row"
          aria-current={entry.id === snapshot.run?.id}
          onClick={() => onHistory(index === 0 ? null : entry.id)}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <span className="line-clamp-2">{entry.idea}</span>
            <span className={styles.metadata}>
              <Status status={entry.status} />
              <Stamp at={entry.createdAt} />
            </span>
          </span>
          {snapshot.run?.id === entry.id && <CheckIcon aria-hidden="true" />}
        </KitchenButton>
      ))}
    </div>
  );
}

function NoteEditor({
  note,
  send,
  close,
  disabled,
}: {
  note?: CookhouseMemory;
  send: Send;
  close?: () => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const [text, setText] = useState(note?.text ?? "");
  const { submit, busy, error } = useSubmission();
  return (
    <form
      className={styles.stack}
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim() || disabled || busy) return;
        void submit(
          () =>
            send({ action: "remember", text: text.trim(), ...(note && { supersedes: note.id }) }),
          () => {
            setText("");
            close?.();
          },
        );
      }}
    >
      <Textarea
        aria-label={gt`Project note`}
        rows={3}
        maxLength={1200}
        value={text}
        placeholder={gt`What should the chefs remember for next time?`}
        onChange={(event) => setText(event.currentTarget.value)}
        disabled={busy}
      />
      <Problem message={error} />
      <div className={styles.actions}>
        <KitchenButton kind="primary" type="submit" disabled={disabled || !text.trim() || busy}>
          {note ? <T>Save changes</T> : <T>Add note</T>}
        </KitchenButton>
        {close && (
          <KitchenButton disabled={busy} onClick={close}>
            <T>Discard changes</T>
          </KitchenButton>
        )}
      </div>
    </form>
  );
}

export function Memory({
  snapshot,
  send,
  disabled,
}: {
  snapshot: CookhouseSnapshot | null;
  send: Send;
  disabled: boolean;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState<string | null>(null);
  if (!snapshot) {
    return (
      <p className={styles.hint}>
        <T>Start a project or open an existing one to save notes for the chefs.</T>
      </p>
    );
  }
  const project = currentNotes(snapshot.profile.memory);
  const saved = new Set(snapshot.profile.memory.map((note) => note.id));
  const unsaved = currentNotes(snapshot.run?.notes ?? []).filter((note) => !saved.has(note.id));
  const labels = {
    assumption: gt`Assumption`,
    observation: gt`Observation`,
    decision: gt`Decision`,
    lesson: gt`Lesson`,
    preference: gt`Preference`,
    verified: gt`Verified result`,
  };
  return (
    <>
      <p className={styles.hint}>
        <T>
          The chefs can use these notes in future work on this project. Leave out passwords and
          private keys.
        </T>
      </p>
      <NoteEditor send={send} disabled={disabled} />
      <div className={styles.list}>
        {project.map((note) =>
          editing === note.id ? (
            <NoteEditor
              key={note.id}
              note={note}
              send={send}
              disabled={disabled}
              close={() => setEditing(null)}
            />
          ) : (
            <div key={note.id} className={styles.note}>
              <div className={styles.metadata}>
                <strong>{labels[note.kind]}</strong>
                <Stamp at={note.createdAt} />
                {note.kind !== "verified" && (
                  <KitchenButton
                    disabled={disabled}
                    onClick={() => setEditing(note.id)}
                    aria-label={gt`Edit note`}
                    title={gt`Edit note`}
                  >
                    <PencilIcon aria-hidden="true" />
                  </KitchenButton>
                )}
              </div>
              <p dir="auto" className="whitespace-pre-wrap">
                {note.text}
              </p>
            </div>
          ),
        )}
      </div>
      {unsaved.length > 0 && (
        <details className={styles.disclosure}>
          <summary>
            <T>Notes from this idea</T> ({unsaved.length})
          </summary>
          {unsaved.map((note) => (
            <div key={note.id} className={styles.note}>
              <strong>{labels[note.kind]}</strong>
              <p dir="auto" className="whitespace-pre-wrap">
                {note.text}
              </p>
            </div>
          ))}
        </details>
      )}
    </>
  );
}
