import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { legeAbbildAb } from "../../scripts/last/nachbau.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { leseInhalt } from "./bestand-fuellen.mjs";

const MIGRATION_UND_ALTER_SQL = "SELECT max(name) AS migration, now() - make_interval(days => $1, hours => 2) AS zeitpunkt FROM schema_migrations";

export async function legeBestandAb(aufbau, { stufe, commit, alterTage }) {
  const ordner = neuerTempOrdner();
  const abbild = join(ordner, "bestand.dump");
  const { inhalt, migration, zeitpunkt } = await mitVerbindung(aufbau.datenbank, async (verbindung) => {
    const { rows } = await verbindung.query(MIGRATION_UND_ALTER_SQL, [alterTage]);
    return { inhalt: await leseInhalt(verbindung), ...rows[0] };
  });
  await legeAbbildAb(aufbau, { abbild, signal: new AbortController().signal });
  const { kunden, anrufe } = inhalt;
  writeFileSync(join(ordner, "beschreibung.json"), JSON.stringify({ stufe, kunden, anrufe, commit, migration, zeitpunkt, groesseBytes: statSync(abbild).size }));
  return { inhalt, ordner, erstellt: zeitpunkt.toISOString() };
}
