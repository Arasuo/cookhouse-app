import type { CookhouseCalculation } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const decodeArithmetic = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      operation: Schema.Literals([
        "sum",
        "difference",
        "product",
        "ratio",
        "mean",
        "median",
        "min",
        "max",
      ]),
      values: Schema.Array(Schema.Finite).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
    }),
  ),
);

const decodeQuery = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      file: Schema.NonEmptyString,
      column: Schema.optionalKey(Schema.NonEmptyString),
      groupBy: Schema.optionalKey(Schema.NonEmptyString),
      filter: Schema.optionalKey(
        Schema.Struct({ column: Schema.NonEmptyString, equals: Schema.String }),
      ),
    }),
  ),
);

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const group = {
  label: Schema.NullOr(Schema.String),
  rows: Schema.Int.check(Schema.isGreaterThan(0)),
};
const measure = Schema.NullOr(Schema.Finite);
const decodeTable = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      source: Schema.NonEmptyString,
      rowCount: count,
      matched: count,
      groups: Schema.Array(
        Schema.Union([
          Schema.Struct({
            ...group,
            numbers: count,
            sum: measure,
            mean: measure,
            min: measure,
            max: measure,
          }),
          Schema.Struct(group),
        ]),
      ).check(Schema.isMaxLength(100)),
    }),
  ),
);

// Proofs are recorded as strings. Only interpret the formats emitted by Tools.calculate and queryTable.
export function readCalculation({ tool, input, result }: CookhouseCalculation) {
  if (input.length > 12_000 || result.length > 8000) return null;
  if (tool === "calculate") {
    const decoded = decodeArithmetic(input);
    if (decoded._tag === "None") return null;
    const { operation, values } = decoded.value;
    const prefix = `${operation} of ${values.length} value(s) = `;
    const answer = Number(result.slice(prefix.length));
    if (!Number.isFinite(answer) || result !== prefix + String(answer)) return null;
    if (operation === "ratio" && (values.length !== 2 || values[1] === 0)) return null;
    return { tool, operation, values, answer };
  }

  const query = decodeQuery(input, { onExcessProperty: "error" });
  const table = decodeTable(result, { onExcessProperty: "error" });
  if (query._tag === "None" || table._tag === "None") return null;
  const { groups, matched, rowCount } = table.value;
  const { column, groupBy } = query.value;
  if (matched > rowCount || groups.reduce((total, item) => total + item.rows, 0) !== matched)
    return null;
  const labels = new Set<string | null>();
  for (const item of groups) {
    if ((groupBy === undefined) !== (item.label === null) || labels.has(item.label)) return null;
    labels.add(item.label);
    if ("numbers" in item !== (column !== undefined)) return null;
    if (
      "numbers" in item &&
      (item.numbers > item.rows ||
        [item.sum, item.mean, item.min, item.max].some(
          (value) => (value === null) !== (item.numbers === 0),
        ))
    )
      return null;
  }
  return { tool, ...query.value, ...table.value };
}

export type Calculation = NonNullable<ReturnType<typeof readCalculation>>;
