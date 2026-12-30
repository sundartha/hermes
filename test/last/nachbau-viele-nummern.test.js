import assert from "node:assert/strict";
import test from "node:test";

import { baueAb, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { ROOT } from "../helpers.js";
import { fuelleBestand, gibJedemKundenEineNummer } from "./bestand-fuellen.mjs";
import { ohneDocker } from "./nachbau-hilfe.js";
import { kundinRuftAn } from "./nachbau-kundin.js";

const ZEITGRENZE_MS = 240_000;
const S3_KUNDEN = Object.freeze({ kundenAb: 0, kunden: 100_000 });
const LEBENDE_NUMMERN_SQL = "SELECT count(*)::int AS lebend FROM number WHERE status = 'active'";

test("Nachbau mit 100.000 lebenden Nummern: ein Neukunde schließt ein Abo ab, bekommt eine aktive Nummer und telefoniert", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const aufbau = await starteAufbau({ verzeichnis: ROOT, ohneCpuGrenze: true });
  t.after(() => baueAb(aufbau));
  const lebend = await mitVerbindung(aufbau.datenbank, async (verbindung) => {
    await fuelleBestand(verbindung, { ...S3_KUNDEN, anrufe: 0 });
    await gibJedemKundenEineNummer(verbindung, S3_KUNDEN);
    const { rows } = await verbindung.query(LEBENDE_NUMMERN_SQL);
    return rows[0].lebend;
  });
  assert.ok(lebend >= S3_KUNDEN.kunden, `vor dem Kauf leben so viele Nummern wie im Bestand S3, es sind ${lebend}`);
  const { hatteNummer, nummer } = await kundinRuftAn(aufbau);
  assert.equal(hatteNummer, false, "die Kundin ist neu");
  assert.ok(nummer, "sie hat jetzt eine Nummer");
});
