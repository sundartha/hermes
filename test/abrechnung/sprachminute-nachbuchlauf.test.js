import assert from "node:assert/strict";
import { test } from "node:test";

import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { neueTestdatenbank } from "../testdatenbank.js";

import {
  EREIGNIS_HEILUNG,
  KEINE_CENT,
  MANDANT_A,
  MANDANT_B,
  MINUTEN,
  abzugMit,
  ereignisStoerung,
  instanz,
  liesAlsMandant,
  minutenEreignis,
  offenerAnruf,
} from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const SCHREIBFEHLER_LOG = "[billing] nachbuchen: Nutzungsereignis nicht gespeichert";
const LESEFEHLER_LOG = "[billing] nachbuchen: Datenbank weg";
const INNERHALB_STUNDEN = 71;
const AUSSERHALB_STUNDEN = 73;
const GRENZE_STUNDEN = 72;
const EINE_MINUTE_IN_STUNDEN = 1 / 60;
const LESE_STOERUNG = `CREATE FUNCTION lesen_weg() RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN
    IF current_query() LIKE '%usage_event%' THEN RAISE EXCEPTION 'Datenbank weg'; END IF;
    RETURN true;
  END $$;
  CREATE POLICY lesen_weg ON call AS RESTRICTIVE FOR SELECT USING (lesen_weg())`;
const LESE_HEILUNG = "DROP POLICY lesen_weg ON call";

const zeilenAnzahl = (hermes, zeile) => {
  const zeilen = hermes.ausgabe().split("\n");
  return zeilen.filter((eine) => eine === zeile).length;
};
const wartetAufZeile = (t, { hermes, zeile, anzahl = 1 }) => hermes.warteBis(t, () => zeilenAnzahl(hermes, zeile) >= anzahl);

async function unberuehrt(hermes, anruf) {
  assert.deepEqual(await hermes.ereignisse(anruf), []);
  assert.equal((await hermes.anrufZeile(anruf)).abgerechnet, false);
}

async function nachgebucht(t, hermes, anruf) {
  await hermes.abgerechnet(t, anruf);
  assert.deepEqual(await hermes.ereignisse(anruf), [minutenEreignis(anruf)]);
}

test("Nach hartem Neustart bucht der Start das fehlende Minuten-Ereignis zum Abheben nach und lässt die Kostendecke unverändert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(({ speicher }) => offenerAnruf(speicher), { stoerung: ereignisStoerung(MANDANT_A) });
  const anruf = lauf.anrufe;
  const alt = await instanz(t, lauf);
  const antwort = await alt.ruf(`/voice/status?callId=${anruf.callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  await wartetAufZeile(t, { hermes: alt, zeile: SCHREIBFEHLER_LOG });
  await unberuehrt(alt, anruf);
  const { ended_at: ende } = await alt.anrufZeile(anruf);
  await alt.fuehreAus(EREIGNIS_HEILUNG);
  await alt.zieheAb();
  await alt.hartBeenden();

  const neu = await instanz(t, lauf);

  await nachgebucht(t, neu, { ...anruf, ende });
  assert.deepEqual(await neu.anrufZeile(anruf), { ended_at: ende, abgerechnet: true, kosten: null }, "am Anruf steht keine Cent-Schätzung");
  assert.equal(await neu.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

test("Der Sweep-Takt bucht einen nach dem Start offen gewordenen Anruf ohne Neustart nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(async ({ speicher }) => ({
    spaeter: await offenerAnruf(speicher, { beendet: false }),
    kontrolle: await offenerAnruf(speicher),
  }));
  const { spaeter, kontrolle } = lauf.anrufe;
  const hermes = await instanz(t, lauf);
  await nachgebucht(t, hermes, kontrolle);
  await hermes.fuehreAus(`SELECT set_config('app.current_tenant', '${MANDANT_A}', false);
    UPDATE call SET status = 'completed', ended_at = '${spaeter.ende}' WHERE id = '${spaeter.callId}'`);
  await unberuehrt(hermes, spaeter);

  hermes.takt();

  await nachgebucht(t, hermes, spaeter);
  assert.equal(await hermes.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

test("Ein Anruf von 5 Minuten mit Faktor 3 wird mit 15 Minuten nachgebucht, ein weiterer Nachbuchlauf ändert daran nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(async ({ speicher }) => ({
    teuer: await offenerAnruf(speicher, { minutenfaktor: 3 }),
    spaeter: await offenerAnruf(speicher, { beendet: false }),
  }));
  const { teuer, spaeter } = lauf.anrufe;
  const einmalFuenfzehnMinuten = [{ ...minutenEreignis(teuer), quantity: 15 }];
  const hermes = await instanz(t, lauf);
  await hermes.abgerechnet(t, teuer);
  assert.deepEqual(await hermes.ereignisse(teuer), einmalFuenfzehnMinuten);
  await hermes.fuehreAus(`SELECT set_config('app.current_tenant', '${MANDANT_A}', false);
    UPDATE call SET status = 'completed', ended_at = '${spaeter.ende}' WHERE id = '${spaeter.callId}'`);

  hermes.takt();
  await nachgebucht(t, hermes, spaeter);

  assert.deepEqual(await hermes.ereignisse(teuer), einmalFuenfzehnMinuten);
});

test("Hat der offene Anruf schon ein Minuten-Ereignis unter anderer Id, wird er nur als abgerechnet markiert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(async ({ speicher }) => {
    const mitMinute = await offenerAnruf(speicher);
    const mitAnderemEreignis = await offenerAnruf(speicher);
    const ereignis = (anruf, kind) =>
      speicher.recordUsageEventBestaetigt({ id: `ue_${kind}_${anruf.callId}`, tenantId: MANDANT_A, callId: anruf.callId, kind, quantity: MINUTEN, costCents: KEINE_CENT });
    await ereignis(mitMinute, "voice_minute");
    await ereignis(mitAnderemEreignis, "ai_token");
    return { mitMinute, mitAnderemEreignis, vorhandeneId: `ue_voice_minute_${mitMinute.callId}` };
  });
  const { mitMinute, mitAnderemEreignis, vorhandeneId } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await hermes.abgerechnet(t, mitAnderemEreignis);
  await hermes.abgerechnet(t, mitMinute);
  assert.deepEqual(
    (await hermes.ereignisse(mitMinute)).map((zeile) => zeile.id),
    [vorhandeneId],
  );
  const arten = (await hermes.ereignisse(mitAnderemEreignis)).map((zeile) => zeile.kind);
  assert.deepEqual(arten.toSorted(), ["ai_token", "voice_minute"]);
});

test("Ein vor 71 Stunden beendeter Anruf wird nachgebucht, ein vor 73 Stunden beendeter bleibt offen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(async ({ speicher }) => {
    const anruf = (endeVorStunden) => offenerAnruf(speicher, { endeVorStunden });
    return {
      ausserhalb: await anruf(AUSSERHALB_STUNDEN),
      knappAusserhalb: await anruf(GRENZE_STUNDEN + EINE_MINUTE_IN_STUNDEN),
      innerhalb: await anruf(INNERHALB_STUNDEN),
      aufDerGrenze: await anruf(GRENZE_STUNDEN),
    };
  });
  const { ausserhalb, knappAusserhalb, innerhalb, aufDerGrenze } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await nachgebucht(t, hermes, innerhalb);
  await nachgebucht(t, hermes, aufDerGrenze);
  await unberuehrt(hermes, ausserhalb);
  await unberuehrt(hermes, knappAusserhalb);
});

test("Ein laufender Anruf bleibt beim Nachbuchen unberührt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(async ({ speicher, db }) => {
    const laufend = await offenerAnruf(speicher, { endeVorStunden: 0, beendet: false });
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT_A]);
    await db.query("UPDATE call SET ended_at = $2 WHERE id = $1", [laufend.callId, laufend.ende]);
    return { laufend, kontrolle: await offenerAnruf(speicher) };
  });
  const { laufend, kontrolle } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await nachgebucht(t, hermes, kontrolle);
  await unberuehrt(hermes, laufend);
  assert.equal(await hermes.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

test("Scheitert das Nachbuchen für einen Mandanten, wird der andere nachgebucht und der erste beim nächsten Takt geholt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(
    async ({ speicher }) => ({
      gestoert: await offenerAnruf(speicher, { mandant: MANDANT_A }),
      gesund: await offenerAnruf(speicher, { mandant: MANDANT_B }),
    }),
    { stoerung: ereignisStoerung(MANDANT_A) },
  );
  const { gestoert, gesund } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await nachgebucht(t, hermes, gesund);
  await wartetAufZeile(t, { hermes, zeile: SCHREIBFEHLER_LOG });
  await unberuehrt(hermes, gestoert);
  assert.equal((await hermes.ruf("/healthz")).status, HTTP_OK);
  await hermes.fuehreAus(EREIGNIS_HEILUNG);
  hermes.takt();
  await nachgebucht(t, hermes, gestoert);
  assert.equal(await hermes.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
  assert.equal(await hermes.nutzung(MANDANT_B), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

test("Scheitert das Lesen der offenen Anrufe beim Start oder im Takt, steht es im Log und der nächste Takt bucht nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(({ speicher }) => offenerAnruf(speicher), { stoerung: LESE_STOERUNG });
  const anruf = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await wartetAufZeile(t, { hermes, zeile: LESEFEHLER_LOG });
  assert.equal((await hermes.ruf("/healthz")).status, HTTP_OK);
  hermes.takt();
  await wartetAufZeile(t, { hermes, zeile: LESEFEHLER_LOG, anzahl: 2 });
  await hermes.fuehreAus(LESE_HEILUNG);
  await unberuehrt(hermes, anruf);
  hermes.takt();
  await nachgebucht(t, hermes, anruf);
});

test("Eine schreibende Anfrage im Kind meldet dem Elternprozess eine Änderung, und der Auftrag liefert daneben sein Ergebnis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(({ speicher }) => offenerAnruf(speicher, { beendet: false }));
  const anruf = lauf.anrufe;
  const hermes = await instanz(t, lauf);
  const gemeldet = [];
  const merken = (quelle) => gemeldet.push(quelle);
  hermes.aenderungen.on("aenderung", merken);

  const ergebnis = await hermes.fuehreAus(`SELECT set_config('app.current_tenant', '${MANDANT_A}', false);
    UPDATE call SET goal = 'Beleg' WHERE id = '${anruf.callId}'`);
  hermes.aenderungen.off("aenderung", merken);

  assert.ok(gemeldet.includes("speicher"), "Die schreibende Anfrage meldet vor ihrer Antwort eine Änderung an den Elternprozess");
  assert.deepEqual(
    ergebnis.map(({ command, rowCount }) => ({ command, rowCount })),
    [{ command: "SELECT", rowCount: 1 }, { command: "UPDATE", rowCount: 1 }],
  );
});

test("Eine Lese-Anfrage über lies meldet an der Datenbank-Hülle des Kinds keine Änderung, eine schreibende Anfrage meldet eine", async () => {
  const db = await neueTestdatenbank();
  const gemeldet = [];
  const merken = (quelle) => gemeldet.push(quelle);
  testdatenbankAenderungen.on("aenderung", merken);
  try {
    const zeilen = await liesAlsMandant(db, { mandant: MANDANT_A, text: "SELECT current_setting('app.current_tenant') AS mandant", werte: [] });
    assert.deepEqual(zeilen, [{ mandant: MANDANT_A }]);
    assert.deepEqual(gemeldet, [], "Eine Lese-Anfrage über lies meldet keine Änderung");

    await db.exec("CREATE TABLE beleg (wert int); INSERT INTO beleg VALUES (1)");
    assert.deepEqual(gemeldet, ["datenbank"], "Eine schreibende Anfrage meldet genau eine Änderung");
  } finally {
    testdatenbankAenderungen.off("aenderung", merken);
  }
});
