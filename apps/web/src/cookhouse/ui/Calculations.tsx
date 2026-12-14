import type { CookhouseCalculation, CookhouseRun } from "@t3tools/contracts";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";
import { Stamp } from "./KitchenControls";
import { type Calculation, readCalculation } from "./calculations.logic";
import styles from "./calculations.module.css";
import kitchen from "./kitchen.module.css";

const operations = {
  sum: msg("Total"),
  difference: msg("Difference"),
  product: msg({ context: "result of multiplication" })`Product`,
  ratio: msg("Ratio"),
  mean: msg("Average"),
  median: msg("Median"),
  min: msg("Lowest"),
  max: msg("Highest"),
};

function Arithmetic({ calculation }: { calculation: Extract<Calculation, { tool: "calculate" }> }) {
  const m = useMessages();
  const locale = useLocale();
  const { operation, values, answer } = calculation;
  const format = new Intl.NumberFormat(locale, { maximumSignificantDigits: 21 }).format;
  const numbers = values.map((n) => (n < 0 ? `(${format(n)})` : format(n)));
  const operator = { sum: " + ", difference: " − ", product: " × ", ratio: " ÷ " };
  const expression =
    operation === "mean"
      ? `(${numbers.join(" + ")}) ÷ ${format(values.length)}`
      : operation === "min" || operation === "max" || operation === "median"
        ? numbers.join(" · ")
        : numbers.join(operator[operation]);
  const inputs = (
    <p className={styles.inputs} dir="ltr">
      {expression}
    </p>
  );
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <strong>{m(operations[operation])}</strong>
        <strong className={styles.answer} dir="ltr">
          {format(answer)}
        </strong>
      </div>
      {values.length > 10 ? (
        <details>
          <summary>
            <T>Input values</T> ({format(values.length)})
          </summary>
          {inputs}
        </details>
      ) : (
        inputs
      )}
    </>
  );
}

const statistics = ["sum", "mean", "min", "max"] as const;

function TableResult({ calculation }: { calculation: Extract<Calculation, { tool: "table" }> }) {
  const gt = useGT();
  const m = useMessages();
  const { source, column, groupBy, filter, rowCount, matched, groups } = calculation;
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale, { maximumSignificantDigits: 21 }).format;
  const compact = new Intl.NumberFormat(locale, { maximumSignificantDigits: 7 }).format;
  const hasBlanks = groups.some((group) => "numbers" in group && group.numbers < group.rows);
  const blank = (
    <em>
      <T>Blank</T>
    </em>
  );
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <strong>
          <bdi>{source}</bdi>
        </strong>
        <span className={kitchen.hint}>
          {gt`Rows used · ${{ matched: format(matched) }} / ${{ total: format(rowCount) }}`}
        </span>
      </div>
      {(filter || column || groupBy) && (
        <div className={kitchen.metadata}>
          {filter && (
            <span>
              <T context="condition used to select rows">Filter</T> · <bdi>{filter.column}</bdi> ={" "}
              <bdi className="whitespace-pre-wrap">{filter.equals || blank}</bdi>
            </span>
          )}
          {column && (
            <span>
              <T>Numeric column</T> · <bdi>{column}</bdi>
            </span>
          )}
          {groupBy && (
            <span>
              <T>Grouped by</T> · <bdi>{groupBy}</bdi>
            </span>
          )}
        </div>
      )}
      {matched === 0 ? (
        <p className={kitchen.hint}>
          <T>No rows matched this filter.</T>
        </p>
      ) : (
        <div className={styles.scroll} role="region" aria-label={source} tabIndex={0}>
          <table aria-label={column ?? source}>
            <thead>
              <tr>
                {groupBy && (
                  <th scope="col" className={styles.group}>
                    <bdi>{groupBy}</bdi>
                  </th>
                )}
                <th scope="col">
                  <T>Rows</T>
                </th>
                {column && (
                  <>
                    {hasBlanks && (
                      <th scope="col">
                        <T>Numbers</T>
                      </th>
                    )}
                    {statistics.map((key) => (
                      <th scope="col" key={key}>
                        {m(operations[key])}
                      </th>
                    ))}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <tr key={group.label ?? ""}>
                  {group.label !== null && (
                    <th scope="row" className={styles.group}>
                      <bdi>{group.label || blank}</bdi>
                    </th>
                  )}
                  <td>{format(group.rows)}</td>
                  {"numbers" in group && (
                    <>
                      {hasBlanks && <td>{format(group.numbers)}</td>}
                      {statistics.map((key) => {
                        const value = group[key];
                        if (value === null)
                          return (
                            <td key={key}>
                              <T>No data</T>
                            </td>
                          );
                        const full = format(value);
                        const shortened = key === "mean" ? compact(value) : full;
                        return (
                          <td key={key} aria-label={shortened === full ? undefined : full}>
                            {shortened === full ? full : `≈${shortened}`}
                          </td>
                        );
                      })}
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasBlanks && (
        <p className={kitchen.hint}>
          <T>Blank cells are excluded from the average.</T>
        </p>
      )}
    </>
  );
}

function Proof({ proof, owner }: { proof: CookhouseCalculation; owner: string | undefined }) {
  const calculation = readCalculation(proof);
  return (
    <div className={kitchen.note}>
      <div className={kitchen.metadata}>
        {owner && <strong>{owner}</strong>}
        <Stamp at={proof.at} />
      </div>
      {calculation?.tool === "table" ? (
        <TableResult calculation={calculation} />
      ) : calculation ? (
        <Arithmetic calculation={calculation} />
      ) : (
        <p className={kitchen.hint}>
          <T>This calculation is only available in its original format.</T>
        </p>
      )}
      <details className={styles.original} open={!calculation}>
        <summary>
          <T>Original details</T>
        </summary>
        <dl>
          <dt>
            <T>Input</T>
          </dt>
          <dd>
            <pre dir="ltr">{proof.input}</pre>
          </dd>
          <dt>
            <T>Result</T>
          </dt>
          <dd>
            <pre dir="ltr">{proof.result}</pre>
          </dd>
        </dl>
      </details>
    </div>
  );
}

export function Calculations({
  proofs,
  tasks,
  names,
}: {
  proofs: readonly CookhouseCalculation[];
  tasks: CookhouseRun["tasks"];
  names: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className={kitchen.disclosure} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <T>Calculations</T> ({proofs.length})
      </summary>
      {open &&
        proofs.map((proof) => (
          <Proof
            key={`${proof.taskId}:${proof.at}:${proof.tool}:${proof.input}`}
            owner={names.get(tasks.find((task) => task.id === proof.taskId)?.owner ?? "")}
            proof={proof}
          />
        ))}
    </details>
  );
}
