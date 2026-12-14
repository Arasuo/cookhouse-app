import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import styles from "./KitchenScene.module.css";
import { paint } from "./paint";

const portraits = [
  { skin: "#ffbd84", shade: "#ed815d", hair: "#67353a", shine: "#a44e39" },
  { skin: "#b46747", shade: "#8e4339", hair: "#452739", shine: "#844342" },
  { skin: "#f19e63", shade: "#cd6051", hair: "#45283d", shine: "#784151" },
  { skin: "#ffd1a0", shade: "#f0986b", hair: "#a8462e", shine: "#ef853c" },
  { skin: "#c5794b", shade: "#a14c3e", hair: "#512e36", shine: "#834339" },
  { skin: "#ffbc87", shade: "#db7151", hair: "#ae5b32", shine: "#ffc553" },
];
const scarves = ["#db3d38", "#1d8b7b", "#995ab6", "#e88324", "#386eb5", "#cc3b69"];
const { ink } = paint;

function portraitSeed(id: string) {
  let seed = 0;
  for (const letter of id) {
    seed = Math.imul(seed, 31) + letter.charCodeAt(0);
  }
  return Math.imul(seed, 2654435761) >>> 0;
}

function Toque({ head, color }: { head: boolean; color: string }) {
  return (
    <g transform={head ? undefined : "translate(3 5) scale(.90625 .8)"}>
      <path
        fill={ink}
        d="M23 5h2V3h3V2h9v1h3v2h2v1h6v2h3v3h2v7h-2v3h-3v2h-2v4H18v-4h-2v-2h-3v-3h-2v-7h2V8h3V6h7z"
      />
      <path
        fill={paint.clothShadow}
        d="M25 7h2V5h2V4h7v1h3v2h2v1h6v2h3v2h1v5h-2v3h-4v5H20v-5h-4v-3h-3v-5h2v-2h2V8h7V7z"
      />
      <path
        fill={paint.cream}
        d="M25 7h2V5h2V4h7v1h3v2h2v2h6v1h2v2h1v4h-2v2h-4v4H20v-3h-3v-2h-3v-5h1v-2h2V8h6v1h2z"
      />
      <path
        fill={paint.ivory}
        d="M25 7h2V5h2V4h7v1h2v2h2v7h-2v3h-5v1h-4v-2h-2v-4h-2v4h-2v1h-5v-2h-2v-5h2V8h5v2h2zM42 9h4v1h2v4h-1v2h-4v1h-3v-3h1v-4h1zM21 20h14v2H21z"
      />
      <path fill={paint.crease} d="M22 16h2v3h-2zM27 14h1v4h-1zM38 15h2v4h-2zM19 19h24v1H19z" />
      <path fill={color} d="M20 23h24v2H20z" />
      {head && (
        <>
          <path fill={ink} d="M38 17h3v-2h3v2h3v2h2v5h-2v2h-8v-2h-2v-5h1z" />
          <path fill={paint.tomato} d="M39 19h8v5h-7v-1h-1z" />
          <path fill={paint.honey} d="M40 20h2v2h-2z" />
          <path fill={paint.basil} d="M39 17h3v-1h1v2h3v1h-2v1h-2v-1h-2z" />
        </>
      )}
    </g>
  );
}

function Kerchief({ color }: { color: string }) {
  return (
    <>
      <path
        fill={ink}
        d="M17 24v-6h2v-4h3v-2h4v-2h13v2h4v2h2v3h3v3h2v8h-3v3h-4v-3H18v-4zM47 23h4v-3h6v5h-2v2h-3v2h3v2h2v5h-5v-2h-3v-4h-3z"
      />
      <path
        fill={color}
        d="M19 25v-6h2v-4h3v-1h3v-2h11v2h4v2h2v3h2v3h2v5h-5v-1H21v-1zM49 25h3v-3h3v2h-2v2h-4zM49 28h2v2h2v2h2v2h-2v-1h-2v-2h-2z"
      />
      <path
        fill={paint.gleam}
        d="M19 22h26v2H19zM23 17h2v2h-2zM29 15h2v2h-2zM34 18h2v2h-2zM39 15h2v2h-2zM46 22h1v3h-1z"
      />
      <path fill={paint.light} opacity=".28" d="M21 16h2v-2h4v-2h7v2h-5v1h-4v2h-2v3h-2z" />
    </>
  );
}

type Palette = { skin: string; shade: string; color: string };

function MixingBowl({ skin, shade, color }: Palette) {
  return (
    <>
      <path fill={ink} d="M21 53h23v6h-3v2h-3v2H27v-2h-3v-2h-3z" />
      <path fill={paint.dough} d="M23 54h19v2H23z" />
      <g className={styles.stir}>
        <path fill={ink} d="M30 55v-3h2v-3h2v-3h2v-3h2v-3h4v4h-2v3h-2v3h-2v3h-2v3h-4z" />
        <path fill={paint.wood} d="M32 55v-3h2v-3h2v-3h2v-3h1v-2h2v2h-2v3h-2v3h-2v3h-2v3z" />
        <path fill={ink} d="M37 46h7v2h2v6h-2v1h-5v-1h-2v-2h-2v-4h2z" />
        <path fill={shade} d="M38 47h5v2h1v4h-4v-1h-2v-1h-1v-3h1z" />
        <path fill={skin} d="M38 47h4v2h1v2h-5v-1h-1v-2h1z" />
      </g>
      <path fill={color} d="M23 56h19v2h-3v2h-2v1h-9v-1h-2v-2h-3z" />
      <path fill={paint.gleam} d="M22 55h21v1H22zM25 57h4v1h-4zM28 58h3v1h-3z" />
    </>
  );
}

function ChoppingBoard({ skin, shade, color }: Palette) {
  return (
    <>
      <path fill={ink} d="M11 56h42v6H11zM8 57h3v4H8z" />
      <path fill={paint.wood} d="M12 57h40v4H12zM9 58h3v2H9z" />
      <path fill={paint.yolk} d="M12 57h40v2H12zM14 60h5v1h-5zM33 60h9v1h-9z" />
      <path fill={ink} d="M6 49h4v2h2v-4h4v5h-2v4H7v-2h2v-1H6zM21 52h8v1h5v5H21z" />
      <path fill={paint.leaf} d="M7 50h3v2h2v1H8zM13 48h2v3h-2zM9 54h4v1H9z" />
      <path fill={paint.carrot} d="M22 53h6v1h5v3H22z" />
      <path fill={paint.honey} d="M22 53h5v1h-5zM23 54h7v1h-7z" />
      <g className={styles.chop}>
        <path fill={ink} d="M25 45h14v2h11v5H39v2H27v-2h-2z" />
        <path fill={paint.steel} d="M27 47h10v5H28v-1h-1z" />
        <path fill={paint.ivory} d="M27 47h5v1h-2v2h-3zM28 51h9v1h-9zM34 47h2v1h-2z" />
        <path fill={color} d="M39 49h10v2H39z" />
        <path fill={ink} d="M41 46h7v2h2v6h-2v1h-7v-1h-2v-6h2z" />
        <path fill={shade} d="M42 47h5v2h1v4h-7v-5h1z" />
        <path fill={skin} d="M42 47h4v2h1v1h-3v1h-3v-3h1z" />
      </g>
      <g className={styles.slices}>
        <path fill={ink} d="M34 53h5v2h4v4h-9zM44 54h4v4h-4z" />
        <path fill={paint.carrot} d="M35 54h3v4h-3zM39 56h3v2h-3zM45 55h2v2h-2z" />
        <path fill={paint.honey} d="M35 54h2v2h-2zM39 56h2v1h-2z" />
      </g>
    </>
  );
}

function Skillet({ skin, shade, color }: Palette) {
  return (
    <g className={styles.flip}>
      <g className={styles.omelet}>
        <path fill={ink} d="M21 56v-4h2v-2h4v-1h8v1h3v2h2v4z" />
        <path fill={paint.carrot} d="M22 55v-2h2v-2h4v-1h6v1h3v2h2v2z" />
        <path fill={paint.yolk} d="M23 54v-1h2v-2h3v-1h6v1h2v2h2v1z" />
        <path fill={paint.gleam} d="M25 52h3v1h-3zM28 51h3v1h-3zM33 53h2v1h-2z" />
        <path fill={paint.tomato} d="M30 53h2v2h-2zM34 51h2v1h-2z" />
        <path fill={paint.stem} d="M28 49h2v2h-2zM25 53h2v1h-2zM36 53h2v2h-2z" />
      </g>
      <path fill={ink} d="M17 54h24v-2h6v-2h9v5h-7v2h-6v2h-2v2h-3v2H23v-2h-3v-2h-3z" />
      <path fill={paint.iron} d="M19 56h22v2h-2v2h-3v1H24v-1h-2v-2h-3z" />
      <path fill={paint.rim} d="M19 56h22v1H19zM22 58h4v1h-4zM26 59h3v1h-3z" />
      <path fill={color} d="M46 53h3v-2h6v2h-6v2h-3z" />
      <path fill={ink} d="M43 49h7v2h2v5h-2v2h-7v-2h-2v-5h2z" />
      <path fill={shade} d="M44 50h5v2h1v4h-7v-5h1z" />
      <path fill={skin} d="M44 50h4v2h1v1h-3v1h-3v-3h1z" />
    </g>
  );
}

const headTasks = {
  setup: ChoppingBoard,
  planning: ChoppingBoard,
  building: Skillet,
  checking: MixingBowl,
};
export type CookingPhase = keyof typeof headTasks;

const stationTasks = [ChoppingBoard, Skillet, MixingBowl];

export function Chef({
  id,
  status,
  head,
  lead = false,
  phase,
}: {
  id: string;
  status: string;
  head: boolean;
  lead?: boolean;
  phase?: CookingPhase | undefined;
}) {
  const seed = head ? 0 : portraitSeed(id);
  const { skin, shade, hair, shine } = portraits[seed % portraits.length]!;
  const color = scarves[(seed >>> 6) % scarves.length]!;
  const style = (seed >>> 12) % 4;
  const glasses = (seed >>> 18) % 5 === 1;
  const bandana = (seed >>> 24) % 2 === 1;
  const unhappy = status === "failed" || status === "blocked";
  const working = status === "running" || (phase !== undefined && status === "queued");
  const Tool = !phase
    ? MixingBowl
    : head
      ? headTasks[phase]
      : stationTasks[(seed >>> 10) % stationTasks.length]!;

  return (
    <svg
      ref={working ? observeVisibleAnimation : undefined}
      className={styles.portrait}
      data-preparing={working && phase ? status : undefined}
      viewBox="0 0 64 64"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <path fill={ink} d="M19 41h26v3h3v3h2v4h2v5H12v-5h2v-4h2v-3h3z" />
      <path fill={paint.clothShadow} d="M20 43h24v2h2v3h2v4h2v4H14v-4h2v-4h2v-3h2z" />
      <path fill={paint.cream} d="M20 44h24v2h2v3h1v4H17v-5h2v-3h1zM23 53h18v3H23z" />
      <path fill={paint.ivory} d="M20 45h4v4h-2v2h-5v-3h2v-2h1zM38 46h5v3h-5zM24 51h6v4h-6z" />
      <path
        fill={ink}
        d="M24 50h2v2h-2zM24 54h2v2h-2zM38 50h2v2h-2zM38 54h2v2h-2zM22 43h20v3h-3v2h-4v3h-1v3h-4v-3h-1v-3h-4v-2h-3z"
      />
      <path fill={color} d="M24 43h16v2h-3v2h-3v2h-1v4h-2v-4h-1v-2h-3v-2h-3z" />
      <path fill={paint.honey} d="M31 46h2v2h-2z" />
      {style === 1 && (
        <>
          <path
            fill={ink}
            d="M15 27h7v18h-3v4h-7v-2h-2v-7h3v-4h-1v-5h3zM42 29h8v3h2v5h-1v3h3v7h-2v2h-7v-4h-3z"
          />
          <path fill={hair} d="M15 34h4v10h-2v3h-4v-2h-1v-4h3zM46 35h3v7h3v4h-3v1h-3z" />
          <path fill={shine} d="M12 42h3v2h-3zM47 42h2v3h-2z" />
          <path fill={color} d="M13 39h6v3h-6zM45 39h6v3h-6z" />
        </>
      )}
      <path
        fill={ink}
        d="M18 23h28v3h2v6h2v7h-3v1h-3v2h-3v2h-5v1h-8v-1h-5v-2h-3v-2h-3v-1h-3v-7h2v-6h2z"
      />
      <path fill={shade} d="M20 26h24v8h4v3h-5v3h-3v2h-5v1h-7v-1h-4v-2h-3v-3h-5v-3h4z" />
      <path fill={skin} d="M21 27h21v11h-2v2h-4v1H25v-1h-2v-2h-2zM16 34h2v2h-2zM46 34h2v2h-2z" />
      <path fill={ink} d="M17 23h30v3h2v7h-3v3h-3v-5h-2v-3h-4v-1H26v2h-3v2h-2v5h-3v-3h-3v-7h2z" />
      <path fill={hair} d="M17 25h30v6h-2v3h-1v-5h-2v-2h-5v-1H25v1h-3v2h-2v5h-1v-3h-2z" />
      <path fill={shine} d="M18 26h3v2h-3zM43 26h3v2h-3z" />
      {style === 2 && <path fill={hair} d="M21 25h20v2h-3v2h-4v-2h-3v3h-5v-2h-5z" />}
      {style === 3 && <path fill={hair} d="M22 25h14v2h-4v2h-5v1h-5z" />}
      {bandana && !lead ? <Kerchief color={color} /> : <Toque head={head || lead} color={color} />}
      <path fill={paint.blush} opacity=".65" d="M21 36h4v2h-4zM39 36h4v2h-4z" />
      <path fill={shade} d="M31 35h2v2h-2z" />
      {glasses && <path fill={paint.gleam} opacity=".43" d="M22 30h7v6h-7zM35 30h7v6h-7z" />}
      {status === "completed" ? (
        <path fill={ink} d="M23 34h1v-2h4v2h1v1h-2v-1h-2v1h-2zM35 34h1v-2h4v2h1v1h-2v-1h-2v1h-2z" />
      ) : (
        <>
          <path fill={ink} d="M24 31h4v5h-4zM36 31h4v5h-4z" />
          <path fill={paint.ivory} d="M24 31h2v2h-2zM36 31h2v2h-2z" />
        </>
      )}
      {glasses && (
        <path
          fill={ink}
          fillRule="evenodd"
          d="M20 29h10v2h4v-2h10v7h-2v2h-6v-2h-2v-3h-4v3h-2v2h-6v-2h-2zM22 30h7v7h-7zM35 30h7v7h-7z"
        />
      )}
      {unhappy ? (
        <path fill={ink} d="M29 39h1v-1h4v1h1v1h-2v-1h-2v1h-2z" />
      ) : (
        <path fill={ink} d="M28 37h2v1h4v-1h2v2h-2v1h-4v-1h-2z" />
      )}
      <path fill={ink} d="M15 51h7v2h2v5h-2v1h-7v-1h-2v-5h2z" />
      <path fill={shade} d="M16 52h5v2h1v3h-7v-4h1z" />
      <path fill={skin} d="M16 52h5v2h1v1h-4v1h-3v-3h1z" />
      {working ? (
        <g className={styles.tool}>
          <Tool skin={skin} shade={shade} color={color} />
        </g>
      ) : (
        <>
          <path fill={ink} d="M42 51h7v2h2v5h-2v1h-7v-1h-2v-5h2z" />
          <path fill={shade} d="M43 52h5v1h1v4h-7v-4h1z" />
          <path fill={skin} d="M43 52h5v1h1v2h-3v1h-4v-3h1z" />
        </>
      )}
    </svg>
  );
}
