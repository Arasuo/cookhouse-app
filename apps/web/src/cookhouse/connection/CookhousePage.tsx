import { useAtomValue } from "@effect/atom-react";
import { connectionStatusText } from "@t3tools/client-runtime/connection";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  CookhouseCommand,
  type CookhouseSnapshot,
  type EnvironmentId,
  ScopedProjectRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentSessionState, useEnvironmentsWithScope } from "~/state/session";
import { expectsPrimaryEnvironment, useEnvironmentShellStatus } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { CookhouseView } from "../CookhouseView";
import { kitchenProjects, matchesKitchenTarget, nextKitchenName } from "./CookhousePage.logic";

export type CookhouseViewProps = {
  snapshot: CookhouseSnapshot | null;
  projects: readonly { id: string; name: string }[];
  projectId: string | null;
  connected: boolean;
  canOperate: boolean;
  loading: boolean;
  error: string | null;
  onProject: (id: string | null) => void;
  onHistory: (objectiveId: string | null) => void;
  onCommand: (command: CookhouseCommand) => Promise<void>;
  onAdvanced: () => void;
  onProviders: () => void;
  environmentId: EnvironmentId | null;
};

const projectStorageKey = "cookhouse:project";
const savedProject = Schema.NullOr(ScopedProjectRef);
const validCommand = Schema.is(CookhouseCommand);

export function CookhousePage() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  // Read once so choosing a project in another tab can't redirect an idea in progress.
  const [project, setProject] = useState(() =>
    readLocalStorageValue(projectStorageKey, null, savedProject),
  );
  const [objectiveId, setObjectiveId] = useState<string | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const pending = useRef<symbol | null>(null);

  const { environments, isReady } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const machines = environments.filter((machine) => machine.entry.enabled);
  const readable = useEnvironmentsWithScope(machines, AuthOrchestrationReadScope);
  const environmentId =
    project?.environmentId ??
    primary ??
    (!expectsPrimaryEnvironment() && machines.length === 1 ? machines[0]!.environmentId : null);
  const environment = machines.find((machine) => machine.environmentId === environmentId);
  const phase = environment?.connection.phase;
  const connected = phase === "connected";
  const session = useEnvironmentSessionState(environmentId);
  const canRead = environmentId !== null && readable.has(environmentId);
  const granted = useAtomValue(serverEnvironment.cookhouseCommand.permissionAtom(environmentId));
  const shell = useEnvironmentShellStatus(environmentId);
  const allProjects = useProjects();
  const projects = kitchenProjects(
    allProjects.filter((item) => readable.has(item.environmentId)),
    environmentId,
    new Map(machines.map((machine) => [machine.environmentId, machine.label])),
  );
  const projectId = project?.projectId ?? null;
  const missing =
    project !== null &&
    canRead &&
    shell === "live" &&
    !creating &&
    !projects.some(
      (item) => item.ref.environmentId === environmentId && item.ref.projectId === projectId,
    );

  const live = useEnvironmentQuery(
    connected && project && canRead && !missing
      ? serverEnvironment.cookhouse({
          environmentId: project.environmentId,
          input: { projectId: project.projectId, ...(objectiveId ? { objectiveId } : {}) },
        })
      : null,
    messages,
  );
  const createProject = useAtomCommand(projectEnvironment.createNew, { reportFailure: false });
  const send = useAtomCommand(serverEnvironment.cookhouseCommand, { reportFailure: false });

  const loading =
    !isReady ||
    phase === "available" ||
    phase === "connecting" ||
    (connected && !session.hasError && session.data === null) ||
    (connected && canRead && project !== null && !missing && !live.data && !live.error);
  const canOperate =
    connected && canRead && granted && !loading && (project === null || live.isSuccess);
  const getError = () => {
    if (loading) return null;
    if (!environment) {
      return gt`Choose a project on a connected computer or open the advanced workspace to connect one.`;
    }
    if (!connected) return connectionStatusText(environment.connection, messages);
    if (session.hasError) return gt`Could not check this connection’s permissions.`;
    if (!canRead) return gt`This connection cannot read projects.`;
    if (missing) return gt`This project is unavailable. Choose another project or start a new one.`;
    return live.error ?? commandError;
  };
  const error = getError();

  const selectProject = (next: ScopedProjectRef | null) => {
    setProject(next);
    writeLocalStorageValue(projectStorageKey, next, null, savedProject);
    setObjectiveId(null);
    setCommandError(null);
  };
  const onProject = (id: string | null) => {
    const next = id === null ? null : projects.find((item) => item.id === id)?.ref;
    if (next === undefined) return;
    if (id === projectId && objectiveId === null && live.error) live.refresh();
    pending.current = null;
    setCreating(false);
    selectProject(next);
  };
  const onHistory = (id: string | null) => {
    if (id === objectiveId && live.error) live.refresh();
    setObjectiveId(id);
    setCommandError(null);
  };

  const dispatch = async (machineId: EnvironmentId, command: CookhouseCommand, request: symbol) => {
    let target = projectId;
    if (!target) {
      const created = await createProject({
        environmentId: machineId,
        input: { name: nextKitchenName(allProjects, machineId) },
      });
      if (created._tag === "Failure") {
        return isAtomCommandOutcomeUnknown(created)
          ? gt`The connection closed. Check the project list before trying again.`
          : (errorDisplayMessage(squashAtomCommandFailure(created), messages) ??
              gt`Could not create the project.`);
      }
      target = created.value.projectId;
      // Retain the committed project even if starting its first objective fails.
      if (pending.current === request) selectProject(scopeProjectRef(machineId, target));
    }
    const result = await send({
      environmentId: machineId,
      input: { ...command, projectId: target },
    });
    if (result._tag === "Failure") {
      return isAtomCommandOutcomeUnknown(result)
        ? gt`The connection closed. Check the latest activity before trying again.`
        : (errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
            gt`Could not complete that action.`);
    }
    return null;
  };
  const onCommand = async (command: CookhouseCommand) => {
    if (
      !environmentId ||
      !canOperate ||
      pending.current !== null ||
      !validCommand(command) ||
      !matchesKitchenTarget(command, projectId, live.data?.run?.id ?? null)
    ) {
      const reason = error ?? gt`This project isn’t ready for that action.`;
      if (!pending.current) setCommandError(reason);
      throw new Error(reason);
    }
    const request = Symbol();
    pending.current = request;
    setCommandError(null);
    if (project === null) setCreating(true);
    const problem = await dispatch(environmentId, command, request);
    if (pending.current === request) {
      pending.current = null;
      setCreating(false);
      setCommandError(problem);
      if (!problem && command.action === "start") setObjectiveId(null);
    }
    if (problem) throw new Error(problem);
  };

  return (
    <div {...workspaceAreaProps("kitchen", 1)} className="h-dvh min-w-0 flex-1">
      <CookhouseView
        snapshot={live.data}
        projects={projects}
        projectId={projectId}
        environmentId={environmentId}
        connected={connected}
        canOperate={canOperate}
        loading={loading}
        error={error}
        onProject={onProject}
        onHistory={onHistory}
        onCommand={onCommand}
        onAdvanced={() => void navigate({ to: "/" })}
        onProviders={() =>
          void navigate({
            to: "/settings/providers",
            search: environmentId ? { environmentId } : {},
          })
        }
      />
    </div>
  );
}
