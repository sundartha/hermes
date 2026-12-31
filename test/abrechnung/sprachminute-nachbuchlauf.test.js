import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EREIGNIS_HEILUNG,
  KEINE_CENT,
  MANDANT_A,
  MANDANT_B,
  MINUTEN,
  abzugMit,
  ereignisStoerung,
  instanz,
  minutenEreignis,
  offenerAnruf,
} from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const INNERHALB_STUNDEN = 71;
const AUSSERHALB_STUNDEN = 73;
const GRENZE_STUNDEN = 72;
const EINE_MINUTE_IN_STUNDEN = 1 / 60;
const LESE_STOERUNG = `CREATE SEQUENCE gestoerte_leseversuche;
  GRANT USAGE ON SEQUENCE gestoerte_leseversuche TO PUBLIC;
  CREATE FUNCTION lesen_weg() RETURNS boolean LANGUAGE plpgsql COST 0.0001 AS $$
  BEGIN
    IF current_user NOT LIKE '%_leser' THEN RETURN true; END IF;
    PERFORM nextval('gestoerte_leseversuche');
    RAISE EXCEPTION 'Datenbank weg';
  END $$;
  CREATE POLICY lesen_weg ON usage_event AS RESTRICTIVE FOR SELECT USING (lesen_weg())`;
const LESE_HEILUNG = "DROP POLICY lesen_weg ON usage_event";

const vermerkeEreignis = (speicher, { callId }, kind) =>
  speicher.recordUsageEventBestaetigt({ id: `ue_${kind}_${callId}`, tenantId: MANDANT_A, callId, kind, quantity: MINUTEN, costCents: KEINE_CENT });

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
  await alt.schreibenGestoert(t);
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
    await vermerkeEreignis(speicher, mitMinute, "voice_minute");
    await vermerkeEreignis(speicher, mitAnderemEreignis, "ai_token");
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

test("Ein vor 71 Stunden beendeter Anruf wird nachgebucht, ein vor 73 Stunden beendeter und ein noch laufender bleiben offen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(async ({ speicher, db }) => {
    const anruf = (endeVorStunden) => offenerAnruf(speicher, { endeVorStunden });
    const laufend = await offenerAnruf(speicher, { beendet: false });
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT_A]);
    await db.query("UPDATE call SET ended_at = $2 WHERE id = $1", [laufend.callId, laufend.ende]);
    return {
      laufend,
      ausserhalb: await anruf(AUSSERHALB_STUNDEN),
      knappAusserhalb: await anruf(GRENZE_STUNDEN + EINE_MINUTE_IN_STUNDEN),
      innerhalb: await anruf(INNERHALB_STUNDEN),
      aufDerGrenze: await anruf(GRENZE_STUNDEN),
    };
  });
  const { laufend, ausserhalb, knappAusserhalb, innerhalb, aufDerGrenze } = lauf.anrufe;

  const hermes = await instanz(t, lauf);

  await nachgebucht(t, hermes, innerhalb);
  await nachgebucht(t, hermes, aufDerGrenze);
  await unberuehrt(hermes, ausserhalb);
  await unberuehrt(hermes, knappAusserhalb);
  await unberuehrt(hermes, laufend);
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
  await hermes.schreibenGestoert(t);
  await unberuehrt(hermes, gestoert);
  assert.equal((await hermes.ruf("/healthz")).status, HTTP_OK);
  await hermes.fuehreAus(EREIGNIS_HEILUNG);
  hermes.takt();
  await nachgebucht(t, hermes, gestoert);
  assert.equal(await hermes.nutzung(MANDANT_A), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
  assert.equal(await hermes.nutzung(MANDANT_B), KEINE_CENT, "das Nachbuchen bucht keine Cent-Schätzung");
});

test("Scheitert das Lesen der offenen Anrufe beim Start und im Takt, bleibt Hermes erreichbar, und nach der Störung bucht der nächste Takt nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(
    async ({ speicher }) => {
      const offener = await offenerAnruf(speicher);
      await vermerkeEreignis(speicher, offener, "ai_token");
      return offener;
    },
    { stoerung: LESE_STOERUNG },
  );
  const anruf = lauf.anrufe;
  const arten = async (hermes) => (await hermes.ereignisse(anruf)).map(({ kind }) => kind).toSorted();

  const hermes = await instanz(t, lauf);

  await hermes.lesenGestoert(t, 1);
  assert.equal((await hermes.ruf("/healthz")).status, HTTP_OK);
  hermes.takt();
  await hermes.lesenGestoert(t, 2);
  await hermes.fuehreAus(LESE_HEILUNG);
  assert.deepEqual(await arten(hermes), ["ai_token"], "solange das Lesen scheitert, ist nichts nachgebucht");
  assert.equal((await hermes.anrufZeile(anruf)).abgerechnet, false);
  hermes.takt();
  await hermes.abgerechnet(t, anruf);
  assert.deepEqual(await arten(hermes), ["ai_token", "voice_minute"]);
});
