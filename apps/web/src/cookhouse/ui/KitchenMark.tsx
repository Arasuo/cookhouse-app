import styles from "./kitchen.module.css";

export function KitchenMark() {
  return (
    <span className={styles.brand}>
      <svg aria-hidden="true" viewBox="0 0 24 24" shapeRendering="crispEdges">
        <path
          fill="currentColor"
          d="M8 1h4v1h2v2h1V3h5v3h-1v1h2v2h2v3h1v5h-2v3h-3v2h-4v1H8v-1H5v-2H2v-3H0v-6h1V9h2V7h2V5H4V3h5V2H8z"
        />
        <path
          fill="var(--pixel-shade)"
          d="M5 8h14v2h2v2h1v4h-2v3h-2v1h-4v1H9v-1H6v-1H4v-3H2v-5h1v-1h2z"
        />
        <path fill="var(--pixel-skin)" d="M5 8h13v2h2v3h-1v3h-2v2h-4v1H7v-1H5v-2H3v-5h1v-1h1z" />
        <path fill="var(--pixel-shine)" d="M4 11h2V9h3v2H7v2H4zM4 14h2v2H4z" />
        <path fill="var(--pixel-glint)" d="M5 11h2v2H5zM7 9h1v1H7z" />
        <path fill="currentColor" d="M5 6h13v2h-3v2h-2v1h-3V9H8v1H5V8H4z" />
        <path
          fill="var(--pixel-stem)"
          d="M6 5h3v1h2V3h1v1h1v2h3V5h2v1h-2v1h-3v2h-2V7H9v1H6V7h2V6H6z"
        />
        <path fill="var(--pixel-leaf)" d="M6 5h3v1H6zM11 3h1v3h-1zM14 6h2v1h-2z" />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="0 0 89 13"
        fillRule="evenodd"
        fill="currentColor"
        shapeRendering="crispEdges"
      >
        <path d="M2 4h5v1h1v2H5V6H3v5h2v-1h3v2H7v1H2v-1H1v-1H0V6h1V5h1z" />
        <path d="M11 4h5v1h1v1h1v5h-1v1h-1v1h-5v-1h-1v-1H9V6h1V5h1zM12 6v5h3V6zM21 4h5v1h1v1h1v5h-1v1h-1v1h-5v-1h-1v-1h-1V6h1V5h1zM22 6v5h3V6z" />
        <path d="M29 1h3v6h1V6h1V5h1V4h3v2h-1v1h-1v1h-1v1h1v1h1v1h1v2h-3v-1h-1v-1h-1v-1h-1v3h-3zM39 1h3v4h1V4h3v1h1v1h1v7h-3V6h-2v1h-1v6h-3z" />
        <path d="M51 4h5v1h1v1h1v5h-1v1h-1v1h-5v-1h-1v-1h-1V6h1V5h1zM52 6v5h3V6zM59 4h3v7h2v-1h1V4h3v9h-3v-1h-1v1h-3v-1h-1v-1h-1z" />
        <path d="M71 4h7v2h-6v1h4v1h1v1h1v2h-1v1h-1v1h-7v-2h6v-1h-4V9h-1V8h-1V6h1V5h1zM81 4h5v1h1v1h1v3h-6v2h6v1h-1v1h-6v-1h-1v-1h-1V6h1V5h1zM82 6v1h3V6z" />
      </svg>
      <span className="sr-only">{"cookhouse"}</span>
    </span>
  );
}

export function Sparkle() {
  return (
    <svg aria-hidden="true" viewBox="0 0 18 16" shapeRendering="crispEdges">
      <path
        fill="var(--pixel-orange)"
        d="M6 0h2v4h2v2h3v2h-3v2H8v4H6v-4H4V8H1V6h3V4h2zM14 11h2v1h2v2h-2v2h-2v-2h-2v-2h2z"
      />
      <path fill="var(--pixel-gold)" d="M6 2h2v4h2v2H8v2H6V8H4V6h2z" />
    </svg>
  );
}
