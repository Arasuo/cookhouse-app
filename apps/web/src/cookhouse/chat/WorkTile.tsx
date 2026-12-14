import { paint } from "../art/paint";
import type { WorkKind } from "./kitchenProgress";

const drawings = {
  idea: (
    <>
      <path fill={paint.honey} d="M10 3h8v2h3v3h2v8h-3v3h-2v3h-8v-3H8v-3H5V8h2V5h3z" />
      <path fill={paint.gleam} d="M10 5h7v2h2v7h-2v3h-7v-2H8V8h2z" />
      <path fill={paint.ivory} d="M11 7h4v2h-3v3h-2V9h1z" />
      <path fill={paint.cocoa} d="M9 20h10v5h-3v2h-4v-2H9z" />
      <path fill={paint.cream} d="M11 22h6v1h-6z" />
      <path
        fill={paint.wood}
        d="M0 9h3v2H0zM25 9h3v2h-3zM2 2h2v2H2zM23 2h2v2h-2zM2 17h2v2H2zM24 17h2v2h-2z"
      />
    </>
  ),
  plan: (
    <>
      <path fill={paint.dough} d="M4 3h16v2h3v20H4z" />
      <path fill={paint.ivory} d="M6 4h12v2h3v17H6z" />
      <path fill={paint.russet} d="M7 7h10v2H7zM7 11h7v2H7zM7 15h5v2H7z" />
      <path
        fill={paint.carrot}
        d="M12 18h2v-2h2v-2h2v-2h2v-2h2V8h2V6h2v2h2v4h-2v2h-2v2h-2v2h-2v2h-2v2h-6z"
      />
      <path fill={paint.ink} d="M11 20h3v3h-3zM22 8h2v2h2v2h-2v-2h-2z" />
    </>
  ),
  build: (
    <>
      <path fill={paint.cocoa} d="M4 12h3V9h4V5h6v4h4v3h3v12H4z" />
      <path fill={paint.honey} d="M5 13h18v4H5zM12 7h4v3h-4z" />
      <path fill={paint.blush} d="M6 18h16v4H6zM7 11h14v2H7z" />
      <path fill={paint.cream} d="M11 15h6v4h-6zM6 13h5v1H6z" />
      <path fill={paint.ivory} d="M19 4h2V2h1v2h2v1h-2v2h-1V5h-2z" />
    </>
  ),
  design: (
    <>
      <path fill={paint.wood} d="M9 3h9v2h4v3h3v10h-3v3h-4v-3h-5v4h3v3H8v-2H5v-3H3V9h2V6h4z" />
      <path fill={paint.dough} d="M9 5h9v2h3v3h2v7h-3v-2h-7v2h-2v5H8v-2H6V9h3z" />
      <path fill={paint.tomato} d="M8 9h4v4H8z" />
      <path fill={paint.steel} d="M14 7h4v4h-4z" />
      <path fill={paint.basil} d="M18 12h4v3h-4z" />
      <path fill={paint.iron} d="M7 15h3v3H7z" />
    </>
  ),
  check: (
    <>
      <path fill={paint.enamel} d="M9 3h10v2h4v4h2v10h-2v4h-4v2H9v-2H5v-4H3V9h2V5h4z" />
      <path fill={paint.mint} d="M9 5h10v2h3v4h1v7h-2v3h-3v2h-8v-2H7v-3H5v-8h2V7h2z" />
      <path
        fill={paint.ivory}
        d="M7 13h3v2h2v2h1v-2h2v-2h2v-2h2V9h3v4h-2v2h-2v2h-2v2h-2v2h-3v-2H9v-2H7z"
      />
    </>
  ),
  search: (
    <>
      <path
        fill={paint.ink}
        d="M7 3h10v2h3v3h2v8h-3v3h2v2h2v2h2v3h-5v-2h-2v-2h-2v-2H7v-2H4v-3H2V8h2V5h3z"
      />
      <path fill={paint.enamel} d="M8 5h8v2h2v2h2v5h-2v2h-2v2H8v-2H6v-2H4V9h2V7h2z" />
      <path fill={paint.mint} d="M8 7h7v2h2v5h-2v2H8v-2H6V9h2z" />
      <path fill={paint.light} d="M9 8h4v2h-3v3H8v-3h1z" />
    </>
  ),
  team: (
    <>
      <path fill={paint.ink} d="M13 7h2v5h8v7h-2v-5H7v5H5v-7h8z" />
      <path fill={paint.tomato} d="M10 2h8v8h-8z" />
      <path fill={paint.enamel} d="M2 17h8v8H2z" />
      <path fill={paint.iron} d="M18 17h8v8h-8z" />
      <path fill={paint.ivory} d="M12 4h4v2h-4zM4 19h4v2H4zM20 19h4v2h-4z" />
    </>
  ),
  reply: (
    <>
      <path fill={paint.ink} d="M3 4h22v16H13v2h-3v2H7v-4H3z" />
      <path fill={paint.mint} d="M5 6h18v12H11v2H9v-2H5z" />
      <path fill={paint.enamel} d="M8 11h3v3H8zM13 11h3v3h-3zM18 11h3v3h-3z" />
    </>
  ),
  wait: (
    <path
      fill={paint.russet}
      d="M7 4h14v3h2v6h-3v2h-3v3h-5v-5h4v-2h2V8h-8v3H5V7h2zM12 21h5v5h-5z"
    />
  ),
  stop: <path fill={paint.tomato} d="M5 5h18v18H5z" />,
};

export function WorkTile({ kind }: { kind: WorkKind | "idea" }) {
  return (
    <svg aria-hidden="true" shapeRendering="crispEdges" viewBox="0 0 28 28">
      {drawings[kind]}
    </svg>
  );
}
