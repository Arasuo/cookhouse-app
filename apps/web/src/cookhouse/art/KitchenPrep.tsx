import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import styles from "./KitchenScene.module.css";
import { paint } from "./paint";

function Range() {
  return (
    <>
      <g className={styles.ignite}>
        <path fill={paint.honey} opacity=".5" d="M284 87h38v6h-38zM276 39h52v6h-52z" />
        <path fill={paint.gleam} d="M277 39h50v2h-50zM300 88h2v2h-2zM304 88h2v2h-2z" />
        <g className={styles.flame}>
          <path
            fill={paint.flame}
            d="M280 69v-5h2v-2h2v3h3v2h3v-4h2v-2h2v4h2v1h3v-2h2v-2h2v3h2v4zM309 69v-4h2v-2h2v3h4v-3h2v-2h1v4h2v1h2v-3h2v2h2v4z"
          />
          <path
            fill={paint.honey}
            d="M281 69v-3h2v-2h1v3h7v-2h2v-2h1v4h7v-2h2v2h1v2zM310 69v-2h2v-2h1v2h5v-2h2v2h5v-2h1v2h1v2z"
          />
          <path
            fill={paint.gleam}
            d="M282 67h2v2h-2zM287 68h4v1h-4zM292 66h2v3h-2zM298 68h3v1h-3zM302 67h1v2h-1zM311 67h2v2h-2zM318 67h2v2h-2zM324 68h2v1h-2z"
          />
        </g>
      </g>
      <g fill={paint.ivory}>
        <path className={styles.steam} d="M283 53v-4h2v-3h-1v-2h3v3h1v3h-2v3zM282 42h2v2h-2z" />
        <path className={styles.steam} d="M299 52v-2h-2v-4h2v-2h3v3h-2v2h2v3zM300 41h2v2h-2z" />
      </g>
      <g className={styles.sizzle}>
        <path fill={paint.cocoa} d="M310 62v-3h2v-1h3v1h2v-2h5v2h3v3z" />
        <path fill={paint.flame} d="M311 60h4v2h-4zM319 59h4v3h-4z" />
        <path fill={paint.yolk} d="M315 61h3v1h-3zM318 58h3v2h-3z" />
        <path fill={paint.leaf} d="M313 58h3v2h-3zM322 59h3v2h-3z" />
      </g>
    </>
  );
}

function Flour() {
  return (
    <g className={styles.flour}>
      <path fill={paint.cocoa} d="M156 111V97h2v-3h2v-3h-2v-5h4v1h4v-2h5v6h-2v3h2v2h2v15z" />
      <path fill={paint.crust} d="M158 109V98h2v-3h2v-5h-2v-2h4v1h3v-2h2v3h-2v5h2v2h2v12z" />
      <path
        fill={paint.dough}
        d="M158 107v-9h2v-3h2v-2h4v3h2v2h1v9zM161 88h2v3h-2zM166 88h2v3h-2z"
      />
      <path fill={paint.ivory} d="M158 105v-6h2v-3h4v2h-2v2h-2v5zM161 95h5v1h-5z" />
      <path
        fill={paint.russet}
        d="M159 91h11v2h-11zM161 100h2v1h1v-3h2v3h1v-1h2v3h-2v2h-1v2h-2v-2h-1v-2h-2z"
      />
      <path fill={paint.carrot} d="M161 91h4v1h-4zM164 99h1v4h-1z" />
    </g>
  );
}

function Utensils() {
  return (
    <>
      <g className={styles.spoon}>
        <path
          fill={paint.ink}
          d="M226 96v-5h-2v-5h-2v-4h-3v-2h-2v-4h-1v-5h2v-2h5v2h2v3h1v6h-1v3h2v5h2v8z"
        />
        <path
          fill={paint.wood}
          d="M227 94v-5h-2v-5h-2v-4h-3v-2h-1v-3h-1v-3h2v-1h2v2h2v5h-1v1h1v4h2v5h2v6z"
        />
        <path fill={paint.honey} d="M218 72h2v3h1v2h-2v-2h-1zM223 80h1v3h-1zM225 85h1v3h-1z" />
      </g>
      <g className={styles.whisk}>
        <path
          fill={paint.ink}
          d="M230 96v-6h2v-5h2v-9h2v-4h2v-2h6v2h2v7h-2v3h-2v2h-3v2h-2v5h-2v5z"
        />
        <path fill={paint.steel} d="M235 84v-7h2v-4h2v-2h4v2h2v5h-2v3h-2v2h-3v1z" />
        <path fill={paint.ink} d="M236 81v-3h2v-4h2v3h-1v3h-2v1zM239 81v-2h2v-4h2v3h-1v2h-1v1z" />
        <path
          fill={paint.ivory}
          d="M235 77h1v5h-1zM237 73h2v2h-2zM239 71h4v2h-4zM239 77h1v2h-1zM243 77h1v2h-1z"
        />
        <path fill={paint.tomato} d="M232 95v-5h2v-5h2v5h-2v5z" />
      </g>
      <g className={styles.crock}>
        <path fill={paint.ink} d="M221 90h19v6h-1v12h-2v3h-13v-3h-2V96h-1z" />
        <path fill={paint.enamel} d="M223 92h15v3h-1v12h-2v2h-10v-2h-1V95h-1z" />
        <path fill={paint.mint} d="M223 92h13v2h-13zM224 97h10v10h-10z" />
        <path
          fill={paint.gleam}
          d="M223 92h14v1h-14zM225 97h2v4h-2zM231 100h2v2h2v2h-2v2h-2v-2h-2v-2h2z"
        />
        <path fill={paint.cocoa} d="M220 104h2v-2h3v-1h7v2h3v2h1v4h-2v2h-9v-1h-3v-2h-2z" />
        <path fill={paint.tomato} d="M222 104h3v-1h6v1h2v2h1v2h-2v2h-6v-1h-2v-2h-2z" />
        <path fill={paint.honey} d="M225 105h3v1h-2v1h-1z" />
        <path fill={paint.stem} d="M225 101h3v-2h2v3h3v1h-3v1h-2v-1h-3z" />
      </g>
    </>
  );
}

export function KitchenPrep() {
  return (
    <svg
      ref={observeVisibleAnimation}
      className={styles.prep}
      viewBox="0 0 384 160"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <Range />
      <Flour />
      <Utensils />
    </svg>
  );
}
