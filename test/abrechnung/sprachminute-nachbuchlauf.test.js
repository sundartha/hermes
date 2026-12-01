import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EREIGNIS_HEILUNG,
  KOSTEN_CENT,
  MANDANT_A,
  MANDANT_B,
  MINUTEN,
  abzugMit,
  ereignisStoerung,
  instanz,
  minutenEreignis,
  offenerAnruf,
  warteBis,
} from "./nachbuchlauf-hilfen.js";

const HTTP_OK = 200;
const SETTLE_LOG = "[billing] settle: Nutzungsereignis nicht gespeichert";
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
const wartetAufZeile = (hermes, zeile, anzahl = 1) => warteBis(() => zeilenAnzahl(hermes, zeile) >= anzahl, hermes.ausgabe);

async function unberuehrt(hermes, anruf) {
  assert.deepEqual(await hermes.ereignisse(anruf), []);
  assert.equal((await hermes.anrufZeile(anruf)).abgerechnet, false);
}

async function nachgebucht(hermes, anruf) {
  await hermes.abgerechnet(anruf);
  assert.deepEqual(await hermes.ereignisse(anruf), [minutenEreignis(anruf)]);
}

test("Nach hartem Neustart bucht der Start das fehlende Minuten-Ereignis zum Anrufende nach und lässt die Kostendecke unverändert", async (t) => {
  const lauf = await abzugMit(({ speicher }) => offenerAnruf(speicher, { kosten: null }));
  const anruf = lauf.anrufe;
  const alt = await instanz(t, lauf);
  await alt.fuehreAus(ereignisStoerung(MANDANT_A));
  const antwort = await alt.ruf(`/voice/status?callId=${anruf.callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  await wartetAufZeile(alt, SETTLE_LOG);
  await warteBis(async () => (await alt.anrufZeile(anruf)).kosten === KOSTEN_CENT, alt.ausgabe);
  await unberuehrt(alt, anruf);
  const { ended_at: ende } = await alt.anrufZeile(anruf);
  await alt.fuehreAus(EREIGNIS_HEILUNG);
  await alt.zieheAb();
  await alt.hartBeenden();

  const neu = await instanz(t, lauf);

  await nachgebucht(neu, { ...anruf, ende });
  assert.deepEqual(await neu.anrufZeile(anruf), { ended_at: ende, abgerechnet: true, kosten: KOSTEN_CENT });
  assert.equal(await neu.nutzung(MANDANT_A), KOSTEN_CENT);
});

test("Der Sweep-Takt bucht einen nach dem Start offen gewordenen Anruf ohne Neustart nach", async (t) => {
  const lauf = await abzugMit(async ({ speicher }) => ({
    spaeter: await offenerAnruf(speicher, { kosten: null }),
    kontrolle: await offenerAnruf(speicher),
  }));
  const { spaeter, kontrolle } = lauf.anrufe;
  const hermes = await instanz(t, lauf);
  await nachgebucht(hermes, kontrolle);
  await hermes.fuehreAus(`SELECT set_config('app.current_tenant', '${MANDANT_A}', false);
    UPDATE call SET estimated_cost_cents = ${KOSTEN_CENT} WHERE id = '${spaeter.callId}'`);
  await unberuehrt(hermes, spaeter);

  hermes.takt();

  await nachgebucht(hermes, spaeter);
  assert.equal(await hermes.nutzung(MANDANT_A), KOSTEN_CENT);
});

test("Hat der offene Anruf schon ein Minuten-Ereignis unter anderer Id, wird er nur als abgerechnet markiert", async (t) => {
  const lauf = await abzugMit(async ({ speicher }) => {
    const mitMinute = await offenerAnruf(speicher);
    const mitAnderemEreignis = await offenerAnruf(speicher);
    const ereignis = (anruf, kind) =>
      speicher.recordUsageEvent({ tenantId: MANDANT_A, callId: anruf.callId, kind, quantity: MINUTEN, costCents: KOSTEN_CENT });
    const vorhanden = ereignis(mitMinute, "voice_minute");
    ereignis(mitAnderemEreignis, "ai_token");
    return { mitMinute, mitAnderemEreignis, vorhandeneId: vorhanden.id };
  });
  const { mitMinute, mitAnderemEreignis, vorhandeneId } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await hermes.abgerechnet(mitAnderemEreignis);
  await hermes.abgerechnet(mitMinute);
  assert.deepEqual(
    (await hermes.ereignisse(mitMinute)).map((zeile) => zeile.id),
    [vorhandeneId],
  );
  const arten = (await hermes.ereignisse(mitAnderemEreignis)).map((zeile) => zeile.kind);
  assert.deepEqual(arten.toSorted(), ["ai_token", "voice_minute"]);
});

test("Ein vor 71 Stunden beendeter Anruf wird nachgebucht, ein vor 73 Stunden beendeter bleibt offen", async (t) => {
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

  await nachgebucht(hermes, innerhalb);
  await nachgebucht(hermes, aufDerGrenze);
  await unberuehrt(hermes, ausserhalb);
  await unberuehrt(hermes, knappAusserhalb);
});

test("Ein Anruf ohne gebuchte Kosten und ein laufender Anruf bleiben beim Nachbuchen unberührt", async (t) => {
  const lauf = await abzugMit(async ({ speicher, db }) => {
    const ohneKosten = await offenerAnruf(speicher, { kosten: null });
    const laufend = await offenerAnruf(speicher, { endeVorStunden: 0, beendet: false });
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT_A]);
    await db.query("UPDATE call SET ended_at = $2 WHERE id = $1", [laufend.callId, laufend.ende]);
    return { ohneKosten, laufend, kontrolle: await offenerAnruf(speicher) };
  });
  const { ohneKosten, laufend, kontrolle } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await nachgebucht(hermes, kontrolle);
  await unberuehrt(hermes, ohneKosten);
  await unberuehrt(hermes, laufend);
  assert.equal(await hermes.nutzung(MANDANT_A), KOSTEN_CENT + KOSTEN_CENT);
});

test("Scheitert das Nachbuchen für einen Mandanten, wird der andere nachgebucht und der erste beim nächsten Takt geholt", async (t) => {
  const lauf = await abzugMit(
    async ({ speicher }) => ({
      gestoert: await offenerAnruf(speicher, { mandant: MANDANT_A }),
      gesund: await offenerAnruf(speicher, { mandant: MANDANT_B }),
    }),
    { stoerung: ereignisStoerung(MANDANT_A) },
  );
  const { gestoert, gesund } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await nachgebucht(hermes, gesund);
  await wartetAufZeile(hermes, SCHREIBFEHLER_LOG);
  await unberuehrt(hermes, gestoert);
  assert.equal((await hermes.ruf("/healthz")).status, HTTP_OK);
  await hermes.fuehreAus(EREIGNIS_HEILUNG);
  hermes.takt();
  await nachgebucht(hermes, gestoert);
  assert.equal(await hermes.nutzung(MANDANT_A), KOSTEN_CENT);
  assert.equal(await hermes.nutzung(MANDANT_B), KOSTEN_CENT);
});

test("Scheitert das Lesen der offenen Anrufe beim Start oder im Takt, steht es im Log und der nächste Takt bucht nach", async (t) => {
  const lauf = await abzugMit(({ speicher }) => offenerAnruf(speicher), { stoerung: LESE_STOERUNG });
  const anruf = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await wartetAufZeile(hermes, LESEFEHLER_LOG);
  assert.equal((await hermes.ruf("/healthz")).status, HTTP_OK);
  hermes.takt();
  await wartetAufZeile(hermes, LESEFEHLER_LOG, 2);
  await hermes.fuehreAus(LESE_HEILUNG);
  await unberuehrt(hermes, anruf);
  hermes.takt();
  await nachgebucht(hermes, anruf);
});

test("Mit dem JSON-Speicher gibt es keine offenen Anrufe zum Nachbuchen", async () => {
  const { offeneSprachminuten } = await import("../../src/store.js");

  assert.equal(typeof offeneSprachminuten, "function");
  assert.deepEqual(await offeneSprachminuten(new Date(0).toISOString()), []);
});
