const INT8 = 20;

function bigintAlsText(ergebnis) {
  for (const feld of ergebnis.fields ?? []) {
    if (feld.dataTypeID !== INT8) continue;
    for (const zeile of ergebnis.rows) {
      if (zeile[feld.name] !== null && zeile[feld.name] !== undefined)
        zeile[feld.name] = String(zeile[feld.name]);
    }
  }
  return ergebnis;
}

export function runnerWieNodePostgres(db) {
  const client = {
    query: async (text, params) => bigintAlsText(await db.query(text, params)),
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}
