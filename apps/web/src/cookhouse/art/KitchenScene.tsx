import { useId, type ReactNode } from "react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { useGT } from "gt-react";
import { Chef, type CookingPhase } from "./Chef";
import { KitchenPrep } from "./KitchenPrep";
import styles from "./KitchenScene.module.css";
import produce from "./island-produce.svg?inline";
import stove from "./island-stove.svg?inline";
import bakery from "./island-bakery.svg?inline";

const worktops = [produce, stove, bakery];

type Agent = {
  bubble?: ReactNode;
  id: string;
  name: string;
  status: string;
  helping?: string;
  chefKey?: string;
};

type KitchenSceneProps = {
  coordinator: Agent;
  speech?: ReactNode;
  stations: readonly { id: string; name: string; chefs: readonly Agent[] }[];
  phase?: CookingPhase | "ready" | "waiting" | "stopped" | undefined;
  motion?: boolean | undefined;
  selectedId?: string | undefined;
  onSelect: (id: string) => void;
};

const marks: Record<string, { color: string; path: string }> = {
  idle: { color: "#886156", path: "M2 2h6v6H2z" },
  queued: {
    color: "#985020",
    path: "M1 0h8v2H8v2H7v2h1v2h1v2H1V8h1V6h1V4H2V2H1zM3 2v1h1v1h2V3h1V2z",
  },
  running: { color: "#13765c", path: "M1 0h2v1h2v1h2v1h2v1h1v2H9v1H7v1H5v1H3v1H1z" },
  waiting: { color: "#a14d10", path: "M1 1h2V0h5v1h1v4H7v1H6v1H4V5h1V4h2V2H3v2H1zM4 8h2v2H4z" },
  paused: { color: "#984c20", path: "M1 1h3v8H1zM6 1h3v8H6z" },
  completed: {
    color: "#13765c",
    path: "M0 4h2v1h1v1h1V5h1V4h1V3h1V2h1V1h2v3H9v1H8v1H7v1H6v1H5v1H3V8H2V7H1V6H0z",
  },
  failed: {
    color: "#b82830",
    path: "M1 0h2v1h1v2h2V1h1V0h2v3H8v1H7v2h1v1h1v3H7V9H6V7H4v2H3v1H1V7h1V6h1V4H2V3H1z",
  },
  cancelled: { color: "#7b5659", path: "M1 4h8v2H1z" },
  blocked: { color: "#b82830", path: "M1 4h1V1h1V0h4v1h1v3h1v6H1zM4 4h2V2H4zM4 6v2h2V6z" },
};

function ChefButton({
  agent,
  head = false,
  phase,
  selectedId,
  onSelect,
}: Pick<KitchenSceneProps, "selectedId" | "onSelect"> & {
  agent: Agent;
  head?: boolean;
  phase: CookingPhase | undefined;
}) {
  const bubbleId = useId();
  const mark = marks[agent.status] ?? marks.idle!;
  const gt = useGT();
  return (
    <button
      type="button"
      className={head ? styles.head : styles.seat}
      aria-label={agent.name}
      aria-describedby={agent.bubble ? bubbleId : undefined}
      data-helping={agent.helping ? "true" : undefined}
      aria-description={
        agent.helping
          ? gt`Helping ${{ role: agent.helping }} · ${{ status: agent.status }}`
          : agent.status
      }
      aria-pressed={selectedId === agent.id}
      onClick={() => onSelect(agent.id)}
    >
      <Chef id={agent.chefKey ?? agent.id} status={agent.status} head={head} phase={phase} />
      {agent.bubble && (
        <span id={bubbleId} className={styles.bubble}>
          {agent.bubble}
        </span>
      )}
      <span className={styles.plate}>
        {agent.helping && (
          <svg viewBox="0 0 9 8" shapeRendering="crispEdges" aria-hidden="true">
            <path
              fill="var(--tomato)"
              d="M1 0h3v1h1V0h3v1h1v3H8v1H7v1H6v1H5v1H4V7H3V6H2V5H1V4H0V1h1z"
            />
          </svg>
        )}
        <svg viewBox="0 0 10 10" shapeRendering="crispEdges" aria-hidden="true">
          <path fill={mark.color} d={mark.path} fillRule="evenodd" />
        </svg>
        <bdi>{agent.name}</bdi>
      </span>
    </button>
  );
}

export function KitchenScene({
  coordinator,
  speech,
  stations,
  phase,
  motion = true,
  selectedId,
  onSelect,
}: KitchenSceneProps) {
  const cooking =
    phase === "setup" || phase === "planning" || phase === "building" || phase === "checking"
      ? phase
      : undefined;
  return (
    <div
      className={styles.kitchen}
      data-house={speech ? true : undefined}
      data-still={!motion || (phase !== undefined && !cooking) || undefined}
    >
      <div className={styles.room}>
        {cooking && <KitchenPrep />}
        {speech && (
          <button
            type="button"
            className={styles.speech}
            aria-haspopup="dialog"
            onClick={() => onSelect(coordinator.id)}
          >
            {speech}
          </button>
        )}
        <ChefButton
          agent={coordinator}
          head
          phase={cooking}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      </div>
      {stations.length > 0 && (
        <div className={styles.stations}>
          {stations.map((station) => (
            <div
              key={station.id}
              role="group"
              aria-label={station.name}
              className={styles.station}
              style={{ width: `calc(var(--seat) * ${Math.max(1.5, station.chefs.length)})` }}
            >
              {station.chefs.length === 0 ? (
                <div className={styles.ingredients} aria-hidden="true" />
              ) : (
                station.chefs.map((chef) => (
                  <ChefButton
                    key={chef.id}
                    agent={chef}
                    phase={cooking}
                    selectedId={selectedId}
                    onSelect={onSelect}
                  />
                ))
              )}
              <div className={styles.sign}>
                <bdi>{station.name}</bdi>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function MiniKitchen({
  lead,
  workers,
  number,
  team,
  motion,
  selectedId,
  onSelect,
}: Pick<KitchenSceneProps, "motion" | "selectedId" | "onSelect"> & {
  lead: Agent | undefined;
  workers: readonly Agent[];
  number: number;
  team: string;
}) {
  const gt = useGT();
  const prefix = useId();
  const waiting = gt`Waiting`;
  const seats = [workers[0], lead, workers[1], ...workers.slice(2)];
  const title = lead?.name ?? team;
  const counter = (
    <>
      <img
        data-worktop=""
        alt=""
        draggable={false}
        src={worktops[(number - 1) % worktops.length]}
      />
      <span className={styles.plaque}>{team}</span>
    </>
  );
  return (
    <section
      className={styles.mini}
      data-mini-kitchen={lead ? "working" : "waiting"}
      aria-label={title}
      data-still={!motion || undefined}
    >
      <div className={styles.bench}>
        {seats.map((agent, index) => {
          const id = agent?.id ?? `standby-${number}-${index}`;
          const chef = (
            <Chef
              id={id}
              status={agent?.status ?? "idle"}
              head={false}
              lead={index === 1}
              phase={agent?.status === "running" ? "building" : undefined}
            />
          );
          if (!agent)
            return (
              <span key={id} className={styles.place} aria-hidden="true">
                {chef}
                {(lead || index === 1) && (
                  <span className={styles.bubble}>
                    <span>{waiting}</span>
                  </span>
                )}
              </span>
            );
          return (
            <button
              key={id}
              type="button"
              className={styles.place}
              aria-label={agent.name}
              aria-describedby={agent.bubble ? `${prefix}-${index}` : undefined}
              aria-haspopup="dialog"
              aria-pressed={selectedId === id}
              onClick={() => onSelect(id)}
            >
              {chef}
              {agent.bubble && (
                <span id={`${prefix}-${index}`} className={styles.bubble}>
                  {agent.bubble}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {lead ? (
        <Tooltip>
          <TooltipTrigger
            render={<button type="button" className={styles.worktop} />}
            aria-label={title}
            aria-haspopup="dialog"
            onClick={() => onSelect(lead.id)}
          >
            {counter}
          </TooltipTrigger>
          <TooltipPopup>{title}</TooltipPopup>
        </Tooltip>
      ) : (
        <div className={styles.worktop}>{counter}</div>
      )}
    </section>
  );
}
