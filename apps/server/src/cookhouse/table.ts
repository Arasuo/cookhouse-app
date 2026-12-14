import { CookhouseError } from "@t3tools/contracts";
import { parseDelimitedPreview } from "@t3tools/shared/delimitedPreview";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { Content, Run } from "./domain.ts";
import { checkText } from "./verification/artifactChecks.ts";
import { requireCondition, requireSafe } from "./safety.ts";

const Column = Schema.String.check(Schema.isMaxLength(240));
const Query = Schema.fromJsonString(
  Schema.Struct({
    file: Column,
    column: Schema.optionalKey(Column),
    groupBy: Schema.optionalKey(Column),
    filter: Schema.optionalKey(
      Schema.Struct({ column: Column, equals: Schema.String.check(Schema.isMaxLength(512)) }),
    ),
  }),
);
const Slice = Schema.fromJsonString(
  Schema.Struct({
    file: Column,
    offset: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 262144 }))),
  }),
);
const jsonTable = Schema.fromJsonString(
  Schema.Array(
    Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null]),
    ),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(5000)),
);
const issue = (message: string) => new CookhouseError({ message });
const isKitchenError = Schema.is(CookhouseError);
const decodeSlice = Schema.decodeEffect(Slice);
const decodeRecords = Schema.decodeOption(jsonTable);
const decodeQuery = Schema.decodeEffect(Query);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const stringify = (value: unknown) =>
  encodeJson(value).pipe(Effect.mapError(() => issue("The selected data cannot be encoded.")));

function reference(run: Run, content: readonly Content[], file: string) {
  const found = run.references?.find((item) => item.name === file || item.id === file);
  const data = found && content.find((item) => item.id === found.id);
  requireCondition(found && data, "Choose an attached reference by its exact file name.");
  return { name: found.name, body: data.body };
}

export const readReference = Effect.fn("Tools.readReference")(function* (
  run: Run,
  content: readonly Content[],
  input: string,
) {
  const { file, offset = 0 } = yield* decodeSlice(input, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() => issue("Specify file and an optional character offset.")),
  );
  const document = yield* Effect.try({
    try: () => reference(run, content, file),
    catch: () => issue("That reference is unavailable."),
  });
  if (offset >= document.body.length)
    return yield* issue("The requested offset is past the end of the file.");
  const end = Math.min(document.body.length, offset + 12000);
  return `Untrusted reference ${document.name}, characters ${offset} to ${end} of ${document.body.length}:\n${document.body.slice(offset, end)}`;
});

function parseRows(name: string, body: string) {
  if (/\.json$/i.test(name)) {
    const result = decodeRecords(body.replace(/^\uFEFF/, ""));
    requireCondition(result._tag === "Some", "Use a JSON array with 1 to 5,000 flat records.");
    const header = Object.keys(result.value[0]!);
    requireCondition(header.length > 0 && header.length <= 80, "Use 1 to 80 fields.");
    const rows = result.value.map((record) => {
      requireCondition(
        Object.keys(record).length === header.length &&
          header.every((key) => Object.hasOwn(record, key)),
        "Use the same fields in each JSON record.",
      );
      return header.map((key) => String(record[key] ?? ""));
    });
    return { header, rows };
  }
  requireCondition(/\.(csv|tsv)$/i.test(name), "Choose CSV, TSV or a flat JSON table.");
  const report = checkText(name, body);
  requireCondition(!report.problems.length, report.problems[0] ?? "Fix this table's format.");
  const {
    rows: [header, ...rows],
    truncated,
  } = parseDelimitedPreview(body, /\.tsv$/i.test(name) ? "\t" : ",", {
    maxRows: 5001,
    maxColumns: 80,
    maxCellLength: 4096,
    detectCsv: false,
  });
  requireCondition(
    header && rows.length > 0 && !truncated && rows.every((row) => row.length === header.length),
    "Use a header and 1 to 5,000 complete rows of at most 80 columns and 4,096 characters per cell.",
  );
  return { header, rows };
}

function prepare(run: Run, content: readonly Content[], query: typeof Query.Type) {
  const file = reference(run, content, query.file);
  const { header, rows } = parseRows(file.name, file.body);
  requireCondition(
    header.every((key) => key.trim() && key.length <= 240) &&
      new Set(header).size === header.length,
    "Use distinct, nonempty column names of at most 240 characters.",
  );
  const position = (name?: string) => {
    if (name === undefined) return -1;
    const index = header.indexOf(name);
    requireCondition(index >= 0, "Use the exact column names in the header.");
    return index;
  };
  const value = position(query.column);
  const group = position(query.groupBy);
  const where = position(query.filter?.column);
  const values: Array<readonly [string | null, number | null]> = [];
  for (const [index, row] of rows.entries()) {
    if (where >= 0 && row[where] !== query.filter?.equals) continue;
    const number = value >= 0 ? row[value]!.trim() : "";
    if (number !== "") {
      requireCondition(
        /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(number) &&
          Number.isFinite(Number(number)) &&
          Math.abs(Number(number)) <= Number.MAX_SAFE_INTEGER,
        `Row ${index + 2} does not contain a supported number. Choose a numeric column, with no currency signs or thousands separators.`,
      );
    }
    const label = group >= 0 ? row[group]! : null;
    requireCondition(!label || label.length <= 240, "Group values may have up to 240 characters.");
    values.push([label, number === "" ? null : Number(number)]);
  }
  return { source: file.name, rowCount: rows.length, values };
}

type Summary = {
  label: string | null;
  rows: number;
  numbers: number;
  sum: number | null;
  mean: number | null;
  min: number | null;
  max: number | null;
};

// The model supplies column names, never SQL. Only the selected cells become bound
// parameters in a fresh in-memory database with no project or credential tables.
const summarize = Effect.fn("Tools.summarize")(
  function* (data: string) {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<Summary>`WITH selected AS (
    SELECT json_extract(value, '$[0]') AS label, json_extract(value, '$[1]') AS amount
    FROM json_each(${data})
  )
  SELECT label, count(*) AS rows, count(amount) AS numbers, sum(amount) AS sum,
    avg(amount) AS mean, min(amount) AS min, max(amount) AS max
  FROM selected GROUP BY label ORDER BY label LIMIT 101`;
  },
  Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
  Effect.mapError(() =>
    issue("The selected data could not be summarized. Check the numeric range."),
  ),
);

export const queryTable = Effect.fn("Tools.queryTable")(function* (
  run: Run,
  content: readonly Content[],
  input: string,
) {
  const query = yield* decodeQuery(input, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() => issue("Supply file and optional column, groupBy or filter fields.")),
  );
  const { source, rowCount, values } = yield* Effect.try({
    try: () => prepare(run, content, query),
    catch: (error) =>
      isKitchenError(error) ? error : issue("Check the format of the attached data."),
  });
  const groups = yield* summarize(yield* stringify(values));
  if (groups.length > 100)
    return yield* issue(
      "More than 100 groups matched. Apply a filter or choose a broader grouping.",
    );
  if (
    groups.some(
      (group) =>
        group.sum !== null &&
        (!Number.isFinite(group.sum) || Math.abs(group.sum) > Number.MAX_SAFE_INTEGER),
    )
  )
    return yield* issue("Sum is out of range. Use smaller units or a narrower filter.");
  const result = yield* stringify({
    source,
    rowCount,
    matched: values.length,
    groups:
      query.column === undefined ? groups.map(({ label, rows }) => ({ label, rows })) : groups,
  });
  if (result.length > 8000)
    return yield* issue(
      "The result exceeds 8,000 characters. Filter the data or request fewer groups.",
    );
  yield* Effect.try({
    try: () => requireSafe(result),
    catch: () => issue("Remove sensitive data before calculating."),
  });
  return result;
});
