// oxlint-disable effecttsgo/node-builtin-import -- plain local listeners stand in for services a page must never reach.
import * as NodeDgram from "node:dgram";
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PreviewBrowser from "../../preview/PreviewBrowser.ts";
import * as Verification from "./Verification.ts";

const TEST_BROWSER_ENV = "T3CODE_TEST_HEADLESS_SHELL";

const layerWith = (executable: PreviewBrowser.PreviewBrowser["Service"]["executable"]) =>
  Verification.layer.pipe(
    Layer.provide(
      Layer.succeed(
        PreviewBrowser.PreviewBrowser,
        PreviewBrowser.PreviewBrowser.of({ executable, installed: Effect.succeedNone }),
      ),
    ),
  );
const withoutBrowser = layerWith(Effect.die("This batch must not need a browser."));
const withBrowser = (executable: string) => layerWith(Effect.succeed(executable));

const verify = Effect.fn("VerificationTest.verify")(function* (
  input: Parameters<Verification.Verification["Service"]["verify"]>[0],
) {
  const verification = yield* Verification.Verification;
  return yield* verification.verify(input);
});

const listen = <A extends NodeHttp.Server | NodeDgram.Socket>(
  open: (ready: () => void) => A,
  close: (resource: A, done: () => void) => void,
) =>
  Effect.acquireRelease(
    Effect.callback<A>((resume) => {
      const resource: A = open(() => resume(Effect.succeed(resource)));
    }),
    (resource) => Effect.callback<void>((resume) => close(resource, () => resume(Effect.void))),
  );

describe("Verification", () => {
  it.effect("checks data and document formats without starting a browser", () =>
    Effect.gen(function* () {
      const results = yield* verify({
        checks: [],
        files: [
          { path: "data/scores.json", content: '{ "alice": 3, "bob": [1, 2] }' },
          {
            path: "data/scores.csv",
            content: 'name,note\nalice,"likes ""tea"", cake"\nbob,"two\nlines"\n',
          },
          {
            path: "README.md",
            content: "# Plan\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\n",
          },
          { path: "config.yaml", content: "name: app\nitems:\n  - one\n  - two\n" },
          {
            path: "icon.svg",
            content: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>',
          },
          { path: "styles.css", content: 'a::after { content: "}"; } /* { */ p { color: red }' },
          { path: "notes.txt", content: "Customer interview guide." },
        ],
      });
      expect(results).toEqual([
        { path: "data/scores.json", checks: ["Parses as JSON (an object with 2 keys)"] },
        { path: "data/scores.csv", checks: ["Parses as CSV: 2 data rows with 2 columns each"] },
        {
          path: "README.md",
          checks: [
            "Nonempty Unicode Markdown without NUL characters",
            "Code fences are closed (1)",
            "Tables have matching header and divider rows (1)",
          ],
        },
        { path: "config.yaml", checks: ["Parses as YAML (1 document)"] },
        { path: "icon.svg", checks: ["Well-formed SVG (root <svg>)"] },
        { path: "styles.css", checks: ["Braces, strings and comments are balanced (2 blocks)"] },
        { path: "notes.txt", checks: ["Nonempty Unicode text without NUL characters"] },
      ]);
    }).pipe(Effect.provide(withoutBrowser)),
  );

  it.effect("checks Markdown without requiring a table or code block", () =>
    Effect.gen(function* () {
      const results = yield* verify({
        checks: [],
        files: [
          { path: "list.md", content: "# Welcome\n\n- [ ] Set up chairs\n- [ ] Check the ramp" },
        ],
      });
      expect(results).toEqual([
        { path: "list.md", checks: ["Nonempty Unicode Markdown without NUL characters"] },
      ]);
      const error = yield* verify({
        checks: [],
        files: [{ path: "list.markdown", content: "Invalid\0text" }],
      }).pipe(Effect.flip);
      expect(error.problems[0]).toContain("invalid text");
    }).pipe(Effect.provide(withoutBrowser)),
  );

  it.effect("resolves Markdown links and referenced images against the delivered folder", () =>
    Effect.gen(function* () {
      const guide = {
        path: "docs/guide.md",
        content:
          "[Download](../data/May%20sales.csv?raw=1#totals) ![Chart][plot] [Web](https://example.org/)\n\n[plot]: chart.svg\n\n`[sample](missing.txt)`",
      };
      const error = yield* verify({ files: [guide] }).pipe(Effect.flip);
      expect(error.message).toContain("data/May sales.csv");
      expect(error.message).toContain("docs/chart.svg");
      yield* verify({
        files: [
          guide,
          { path: "data/May sales.csv", content: "amount\n3" },
          { path: "docs/chart.svg", content: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
        ],
      });
    }).pipe(Effect.provide(withoutBrowser)),
  );

  it.effect("distinguishes a retrieved source from invented links and links in code", () =>
    Effect.gen(function* () {
      const research = {
        urls: ["https://public.example/report"],
        supplied: "Use https://other.example/input",
      };
      const checks = yield* verify({
        files: [
          {
            path: "report.md",
            content:
              "[A study](https://public.example/report#numbers) and [context](https://other.example/input). `[example](https://invented.example/)`",
          },
        ],
        research,
      });
      expect(checks[0]?.checks).toContain("Matched 1 linked source(s) to retrieved URLs");
      const error = yield* verify({
        files: [
          { path: "report.md", content: "[Study][1]\n\n[1]: https://public.example/different" },
        ],
        research,
      }).pipe(Effect.flip);
      expect(error.message).toContain("unconfirmed link");
    }).pipe(Effect.provide(withoutBrowser)),
  );

  it.live(
    "measures the actual A4 layout and renders printable Markdown, text and HTML offline",
    (ctx) =>
      Effect.gen(function* () {
        const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
        if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
        const inputs = [
          {
            path: "checklist.md",
            content:
              "# Reading circle\n\n- [ ] Find seating\n- [ ] Arrange a backup\n<script>throw Error()</script>",
          },
          { path: "text.txt", content: "An example <img src=/missing> in text." },
          {
            path: "flyer.html",
            content:
              '<main><a href="text.txt?download">Front</a> <a href="https://example.org/">Website</a></main><p style="break-before:page">Back</p>',
          },
        ];
        const layer = withBrowser(executable);
        const checks = yield* verify({ files: inputs, print: true }).pipe(Effect.provide(layer));
        expect(checks.map((file) => file.checks.at(-1))).toEqual([
          "Chromium A4 print preview: 1 page",
          "Chromium A4 print preview: 1 page",
          "Chromium A4 print preview: 2 pages",
        ]);
        const verification = yield* Verification.Verification.pipe(Effect.provide(layer));
        const pdf = yield* verification.print(
          new Map(inputs.map((file) => [file.path, file.content])),
          "flyer.html",
        );
        expect(new TextDecoder().decode(pdf.data.subarray(0, 5))).toBe("%PDF-");
        expect(pdf.pages).toBe(2);
        const invalid = yield* verification.print(new Map(), "missing.js").pipe(Effect.flip);
        expect(invalid.kind).toBe("defect");
        const blank = yield* verify({
          print: true,
          files: [
            {
              path: "empty.html",
              content: "<style>@media print {main{display:none}}</style><main>Screen only</main>",
            },
          ],
        }).pipe(Effect.flip, Effect.provide(layer));
        expect(blank.message).toContain("empty.html: The print layout");
      }),
  );

  it.effect("reports every defect at once in a bounded message a model can act on", () =>
    Effect.gen(function* () {
      const error = yield* verify({
        checks: [{ action: "click", selector: "#go", value: "" }],
        files: [
          { path: "data.json", content: '{\n  "name": "x",\n}' },
          { path: "rows.csv", content: "a,b\n1,2\n3,4,5\n" },
          { path: "guide.md", content: "# Guide\n\n```sh\nnpm start\n" },
          { path: "broken.yaml", content: "a: 1\na: 2\n" },
          { path: "logo.svg", content: "<svg><g></svg>" },
          { path: "main.css", content: "body { color: red;\n" },
          { path: "empty.txt", content: "  \n" },
          ...Array.from({ length: 5 }, (_, index) => ({ path: `bad-${index}.json`, content: "{" })),
        ],
      }).pipe(Effect.flip);
      expect(error.kind).toBe("defect");
      expect(error.problems).toHaveLength(9);
      expect(error.problems.slice(0, 8)).toEqual([
        "Browser checks were supplied, but no HTML page in this batch can run them. Deliver the page, such as index.html, with them.",
        "data.json: is not valid JSON: Expected double-quoted property name at line 3, column 1.",
        "rows.csv: is not valid CSV: line 3 has 3 fields but the header on line 1 has 2. Quote fields that contain the delimiter.",
        "guide.md: the code fence opened on line 3 is never closed, so the rest of the file renders as code.",
        "broken.yaml: is not valid YAML: Map keys must be unique at line 2, column 1.",
        "logo.svg: is not well-formed SVG: unexpected close tag at line 1, column 14.",
        "main.css: has a { opened on line 1 that is never closed.",
        "empty.txt: is empty; deliver its full contents.",
      ]);
      expect(error.problems[8]).toBe("5 more problems not shown.");
      expect(error.message.startsWith("Verification found problems.")).toBe(true);
      expect(error.message.length).toBeLessThan(2_000);
    }).pipe(Effect.provide(withoutBrowser)),
  );

  it.effect("keeps artifact defects separate from a browser that cannot run", () =>
    Effect.gen(function* () {
      const layer = layerWith(
        Effect.fail(
          new PreviewBrowser.PreviewBrowserUnsupportedError({ platform: "plan9", arch: "mips" }),
        ),
      );
      const page = { path: "index.html", content: "<h1>Hi</h1><script>let n = 0;</script>" };
      const defect = yield* verify({ files: [page], checks: [] }).pipe(
        Effect.flip,
        Effect.provide(layer),
      );
      expect(defect.kind).toBe("defect");
      expect(defect.problems[0]).toContain(
        "index.html: runs JavaScript, but no browser checks were supplied.",
      );
      expect(defect.problems[1]).toContain("Browser checks could not run: T3's headless browser");

      const unavailable = yield* verify({
        files: [page],
        checks: [{ action: "visible", selector: "h1", value: "" }],
      }).pipe(Effect.flip, Effect.provide(layer));
      expect(unavailable.kind).toBe("unavailable");
      expect(unavailable.message).toContain("the files were not judged");
    }),
  );

  it.live("executes the checks of both integrated pages in fresh browser contexts", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const paths = ["index.html", "team/help.html"];
      const files = paths.map((path) => ({
        path,
        content: `<p></p><script>document.querySelector('p').textContent=localStorage.getItem('first') || '${path}';localStorage.setItem('first','used')</script>`,
      }));
      const recipes = new Map(
        paths.map((path) => [path, [{ action: "text", selector: "p", value: path }] as const]),
      );
      const result = yield* verify({ files, recipes }).pipe(
        Effect.provide(withBrowser(executable)),
      );
      for (const page of result) {
        expect(page.checks).toHaveLength(2);
        expect(page.checks[1]).toContain(page.path);
      }
      recipes.delete("team/help.html");
      const failure = yield* verify({ files, recipes }).pipe(
        Effect.flip,
        Effect.provide(withBrowser(executable)),
      );
      expect(failure.message).toContain("team/help.html: runs JavaScript");
    }),
  );

  it.live(
    "checks linked downloads, offline assets and rendered content even without a click",
    (ctx) =>
      Effect.gen(function* () {
        const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
        if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
        const error = yield* verify({
          files: [
            {
              path: "docs/index.html",
              content: '<a href="../May%20sales.csv?raw=1" download>Download</a>',
            },
            {
              path: "flyer.html",
              content: '<p>Event</p><img src="https://example.org/photo.jpg">',
            },
            { path: "blank.html", content: "<body hidden>Invisible<svg></svg></body>" },
            { path: "bad.html", content: '<p>Chart</p><img src="data:image/png;base64,AAAA">' },
          ],
        }).pipe(Effect.flip, Effect.provide(withBrowser(executable)));
        expect(error.problems).toEqual([
          expect.stringContaining("docs/index.html: requests May sales.csv"),
          expect.stringContaining("https://example.org/photo.jpg"),
          expect.stringContaining("blank.html: renders as an empty page"),
          expect.stringContaining("bad.html: has 1 image that could not be decoded"),
        ]);
      }),
  );

  it.live("requires a visible outcome after an interaction", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const content = '<button onclick="void 0">Save</button><p hidden>Saved</p>';
      const click = { action: "click", selector: "button", value: "" } as const;
      const failure = yield* verify({
        files: ["before.html", "hidden.html", "unused.html"].map((path) => ({ path, content })),
        recipes: new Map([
          ["before.html", [{ action: "visible", selector: "button", value: "" }, click]],
          ["hidden.html", [click, { action: "text", selector: "p", value: "Saved" }]],
          ["unused.html", [{ action: "text", selector: "button", value: "Save" }]],
        ]),
      }).pipe(Effect.flip, Effect.provide(withBrowser(executable)));
      expect(failure.problems).toEqual([
        expect.stringContaining("before.html: has no observable expectation"),
        expect.stringContaining("hidden.html: browser check 2"),
        expect.stringContaining("unused.html: has interactive controls"),
      ]);
    }),
  );

  it.live("runs an app's declared checks in a sandboxed browser", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const results = yield* verify({
        files: [
          {
            path: "index.html",
            content: `<!doctype html><title>Calc</title><link rel="stylesheet" href="styles.css">
<input id="a" type="number"> <input id="b" type="number">
<select id="op"><option value="add">Add</option><option value="mul">Multiply</option></select>
<label><input id="round" type="checkbox"> Round</label>
<button id="go">Go</button><p id="out" hidden></p>
<script src="app.js"></script>`,
          },
          {
            path: "app.js",
            content: `let labels = {};
fetch("labels.json").then((response) => response.json()).then((data) => { labels = data; });
document.getElementById("go").addEventListener("click", () => {
  const a = Number(document.getElementById("a").value);
  const b = Number(document.getElementById("b").value);
  const result = document.getElementById("op").value === "mul" ? a * b : a + b;
  setTimeout(() => {
    const out = document.getElementById("out");
    out.textContent = (labels.result ?? "Result") + ": " + result;
    out.hidden = false;
  }, 50);
});`,
          },
          { path: "labels.json", content: '{ "result": "Total" }' },
          { path: "styles.css", content: "#out { font-weight: bold; }" },
          // Running either would hang the check; it only parses.
          { path: "spin.js", content: "for (;;) {}" },
          { path: "loop.mjs", content: "export const stuck = true;\nwhile (true) {}" },
        ],
        checks: [
          { action: "fill", selector: "#a", value: "6" },
          { action: "fill", selector: "#b", value: "7" },
          { action: "fill", selector: "#op", value: "Multiply" },
          { action: "fill", selector: "#round", value: "true" },
          { action: "visible", selector: "#out", value: "false" },
          { action: "click", selector: "#go", value: "" },
          { action: "text", selector: "#out", value: "Total: 42" },
          { action: "value", selector: "#a", value: "6" },
          { action: "visible", selector: "#out", value: "" },
        ],
      }).pipe(Effect.provide(withBrowser(executable)));
      expect(results).toEqual([
        {
          path: "index.html",
          checks: [
            "Ran offline in sandboxed Chromium without uncaught errors",
            'Filled `#a` with "6"',
            'Filled `#b` with "7"',
            'Selected "Multiply" in `#op`',
            "Checked `#round`",
            "`#out` is hidden",
            "Clicked `#go`",
            '`#out` shows "Total: 42"',
            '`#a` has value "6"',
            "`#out` is visible",
          ],
        },
        { path: "app.js", checks: ["Parses as a classic script (syntax only, not run)"] },
        { path: "labels.json", checks: ["Parses as JSON (an object with 1 key)"] },
        { path: "styles.css", checks: ["Braces, strings and comments are balanced (1 block)"] },
        { path: "spin.js", checks: ["Parses as a classic script (syntax only, not run)"] },
        { path: "loop.mjs", checks: ["Parses as an ES module (syntax only, not run)"] },
      ]);
    }),
  );

  it.live("turns failed checks, script errors and broken references into repair feedback", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const mismatch = yield* verify({
        files: [
          {
            path: "index.html",
            content: `<!doctype html><title>Notes</title>
<script src="https://cdn.example.com/lib.js"></script><img src="logo.png">
<input id="item"><button id="add">Add</button><ul id="list"></ul>
<script>
document.getElementById("add").addEventListener("click", () => {
  const item = document.createElement("li");
  item.textContent = document.getElementById("item").value.toUpperCase() + " password=correct-horse";
  document.getElementById("list").append(item);
});
</script>`,
          },
        ],
        checks: [
          { action: "fill", selector: "#item", value: "milk" },
          { action: "click", selector: "#add", value: "" },
          { action: "text", selector: "#list", value: "milk" },
        ],
      }).pipe(Effect.flip, Effect.provide(withBrowser(executable)));
      expect(mismatch.kind).toBe("defect");
      expect(mismatch.problems).toEqual([
        "index.html: requests logo.png, which is not among the delivered files. Deliver it in this batch or inline the content.",
        'index.html: browser check 3 of 3 (text of `#list` contains "milk") failed: it shows "[omitted: looks like a credential]". Checks 1-2 passed.',
        "index.html: Blocked requests outside the delivered files (pages run offline, so inline or remove them): https://cdn.example.com/lib.js.",
      ]);
      expect(mismatch.message).not.toContain("correct-horse");

      const broken = yield* verify({
        files: [
          {
            path: "index.html",
            content: `<!doctype html><button id="go">Go</button>
<script>
document.getElementById("go").addEventListener("click", () => {
  document.getElementById("missing").focus();
});
</script>`,
          },
          {
            path: "guide.html",
            content: `<h1>Guide</h1><a href="#install">Install</a> <a href="#usage">Usage</a><h2 id="usage">Usage</h2>`,
          },
          {
            path: "total.js",
            content:
              "function total(items) {\n  return items.reduce((sum, item) => sum + item, 0;\n}\n",
          },
          { path: "widget.mjs", content: 'import { x } from "./x.js";\nexport const y = {;\n' },
        ],
        checks: [{ action: "click", selector: "#go", value: "" }],
      }).pipe(Effect.flip, Effect.provide(withBrowser(executable)));
      expect(broken.problems).toEqual([
        "index.html: browser check 1 of 1 (click `#go`) failed: it threw TypeError: Cannot read properties of null (reading 'focus') at index.html:4:37.",
        "guide.html: has in-page links to missing targets: #install. Add matching id attributes or fix the links.",
        "total.js: has a JavaScript syntax error at line 2, column 50: SyntaxError: missing ) after argument list.",
        "widget.mjs: has a JavaScript syntax error at line 2, column 19: SyntaxError: Unexpected token ';'.",
      ]);
    }),
  );

  it.live("explains pages that hang or reload while their checks run", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const [hung, reloaded] = yield* Effect.forEach(
        [
          {
            files: [
              {
                path: "index.html",
                content: `<button id="save">Save</button>
<script>document.getElementById("save").addEventListener("click", () => { while (true) {} });</script>`,
              },
            ],
            checks: [{ action: "click", selector: "#save", value: "" }],
          },
          {
            files: [
              {
                path: "index.html",
                content: `<form><input id="item" name="item"><button id="add">Add</button></form><ul id="list"></ul>
<script>
document.querySelector("form").addEventListener("submit", () => {
  document.getElementById("list").innerHTML += "<li>" + document.getElementById("item").value + "</li>";
});
</script>`,
              },
            ],
            checks: [
              { action: "fill", selector: "#item", value: "milk" },
              { action: "click", selector: "#add", value: "" },
              { action: "text", selector: "#list", value: "milk" },
            ],
          },
        ] as const,
        (input) => verify(input).pipe(Effect.flip, Effect.provide(withBrowser(executable))),
        { concurrency: "unbounded" },
      );
      expect(hung?.problems).toEqual([
        "index.html: browser check 1 of 1 (click `#save`) failed: the page stopped responding; a script may be stuck in an endless loop.",
      ]);
      expect(reloaded?.problems).toEqual([
        'index.html: browser check 3 of 3 (text of `#list` contains "milk") failed: it shows "". Checks 1-2 passed. The page navigated during the checks to index.html?item=milk; a link, or a form submitted without preventDefault(), replaces the page.',
      ]);
    }),
  );

  it.live("keeps generated pages off the network and the host", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const reached: Array<string> = [];
      const server = yield* listen(
        (ready) => {
          const listening = NodeHttp.createServer((request, response) => {
            reached.push(`http ${request.url}`);
            response.end("LOCAL");
          });
          listening.on("upgrade", (request, socket) => {
            reached.push(`upgrade ${request.url}`);
            socket.destroy();
          });
          return listening.listen(0, "127.0.0.1", ready);
        },
        (listening, done) => listening.close(done),
      );
      const udp = yield* listen(
        (ready) => {
          const socket = NodeDgram.createSocket("udp4");
          socket.on("message", () => reached.push("udp"));
          return socket.bind(0, "127.0.0.1", ready);
        },
        (socket, done) => socket.close(done),
      );
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const origin = `http://127.0.0.1:${port}`;
      const error = yield* verify({
        files: [
          {
            path: "index.html",
            content: `<!doctype html><p id="status">waiting</p>
<img src="${origin}/image.png"><link rel="stylesheet" href="http://localhost:${port}/style.css">
<iframe src="${origin}/frame"></iframe><link rel="prefetch" href="${origin}/prefetch">
<script type="speculationrules">{"prerender":[{"source":"list","urls":["${origin}/prerender"]}]}</script>
<script>
fetch("${origin}/fetch").catch(() => {});
fetch("file:///etc/hosts").catch(() => {});
navigator.sendBeacon("${origin}/beacon", "x");
new EventSource("${origin}/events");
try { new WebSocket("ws://127.0.0.1:${port}/socket"); } catch {}
try {
  const transport = new WebTransport("https://127.0.0.1:${udp.address().port}/");
  transport.ready.catch(() => {});
  transport.closed.catch(() => {});
} catch {}
new Worker(URL.createObjectURL(new Blob(['fetch("${origin}/worker").catch(() => {})'], { type: "text/javascript" })));
try {
  const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${udp.address().port}" }] });
  peer.createDataChannel("probe");
  peer.createOffer().then((offer) => peer.setLocalDescription(offer));
} catch {}
window.open("${origin}/popup");
setTimeout(() => { document.getElementById("status").textContent = "done"; }, 2000);
</script>`,
          },
        ],
        checks: [{ action: "text", selector: "#status", value: "done" }],
      }).pipe(Effect.flip, Effect.provide(withBrowser(executable)));
      expect(error.problems).toEqual([expect.stringContaining("Blocked requests outside")]);
      expect(reached).toEqual([]);
    }),
  );
});
