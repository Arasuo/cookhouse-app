import { expect, it } from "vite-plus/test";
import { readCalculation } from "./calculations.logic";

const base = { taskId: "task", at: 0 };

it("uses the saved answer only when its operation and count match the recorded inputs", () => {
  const proof = {
    ...base,
    tool: "calculate" as const,
    input: '{"operation":"median","values":[9,2,5,6]}',
    result: "median of 4 value(s) = 5.5",
  };
  expect(readCalculation(proof)).toMatchObject({ answer: 5.5, values: [9, 2, 5, 6] });
  expect(readCalculation({ ...proof, result: "median of 3 value(s) = 5" })).toBeNull();
  expect(readCalculation({ ...proof, result: "sum of 4 value(s) = 22" })).toBeNull();
});

it("keeps empty groups distinct from zero totals and rejects incomplete summaries", () => {
  const groups = [
    { label: "", rows: 1, numbers: 0, sum: null, mean: null, min: null, max: null },
    { label: "Park", rows: 3, numbers: 2, sum: 0, mean: 0, min: -1, max: 1 },
  ];
  const proof = {
    ...base,
    tool: "table" as const,
    input:
      '{"file":"visits.csv","column":"change","groupBy":"venue","filter":{"column":"day","equals":"Sat"}}',
  };
  const table = { source: "visits.csv", rowCount: 5, matched: 4, groups };
  expect(readCalculation({ ...proof, result: JSON.stringify(table) })).toMatchObject({
    groups,
    filter: { column: "day", equals: "Sat" },
  });
  expect(
    readCalculation({ ...proof, result: JSON.stringify({ ...table, groups: groups.slice(1) }) }),
  ).toBeNull();
  expect(
    readCalculation({
      ...proof,
      result: JSON.stringify({ ...table, groups: [{ label: "Park", rows: 4 }] }),
    }),
  ).toBeNull();
});
