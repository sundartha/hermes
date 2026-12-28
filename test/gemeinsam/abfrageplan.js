import assert from "node:assert/strict";

export function mitschreibenderRunner(db) {
  let abfragen = null;
  const client = {
    query: (text, werte) => {
      abfragen?.push({ text, werte });
      return db.query(text, werte);
    },
    exec: (sql) => db.exec(sql),
  };
  async function gesendeteAbfragen(lesen) {
    const gesendet = [];
    abfragen = gesendet;
    try {
      return { ergebnis: await lesen(), abfragen: gesendet };
    } finally {
      abfragen = null;
    }
  }
  return { runner: { withClient: (fn) => fn(client) }, gesendeteAbfragen };
}

export function knoten(plan) {
  return [plan, ...(plan.Plans ?? []).flatMap(knoten)];
}

function zugriffeAuf(plan, tabelle) {
  return knoten(plan)
    .filter((eintrag) => eintrag["Relation Name"] === tabelle)
    .flatMap((eintrag) => {
      if (eintrag["Node Type"] !== "Bitmap Heap Scan") {
        return [{ art: eintrag["Node Type"], index: eintrag["Index Name"] ?? null }];
      }
      return knoten(eintrag)
        .filter((kind) => kind["Node Type"] === "Bitmap Index Scan")
        .map((kind) => ({ art: kind["Node Type"], index: kind["Index Name"] }));
    });
}

export async function zugriffeDerAbfragen(db, abfragen, tabelle) {
  const zugriffe = [];
  for (const { text, werte } of abfragen) {
    if (!/^\s*(SELECT|WITH)\b/i.test(text) || /set_config/i.test(text)) {
      await db.query(text, werte);
      continue;
    }
    const { rows } = await db.query(`EXPLAIN (FORMAT JSON) ${text}`, werte);
    const [{ Plan: plan }] = rows[0]["QUERY PLAN"];
    zugriffe.push(...zugriffeAuf(plan, tabelle));
  }
  return zugriffe;
}

export function liestUeber(zugriffe, index, leseweg) {
  assert.ok(zugriffe.length > 0, `${leseweg}: die gesendeten Abfragen lesen die Tabelle`);
  assert.deepEqual(
    zugriffe,
    zugriffe.map(({ art }) => ({ art: ["Index Scan", "Index Only Scan", "Bitmap Index Scan"].includes(art) ? art : "Index Scan", index })),
    `${leseweg}: jeder Zugriff läuft über ${index} statt über die ganze Tabelle`,
  );
}
