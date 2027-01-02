import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { makeGracefulShutdown } from "../../src/abschalten.js";
import { LLM_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { bisAngehalten, datenbankAntwortetWeiter, oeffneSpeicherMitHaltestellen } from "../gemeinsam/speicher-mit-haltestellen.js";
import { warteBis } from "../pg-helpers.js";
import { DEUTSCH, eingehenderAnruf, starteUebersetzer } from "./uebersetzer-attrappe.js";

const KUNDE = "t_uebersetzung_beim_abschalten";
const FALL_GRENZE = { timeout: 30_000 };

async function starteUmgebung(t) {
  const modell = await starteUebersetzer();
  t.after(() => modell.close());
  process.env.ANTHROPIC_BASE_URL = modell.url;
  const lage = await oeffneSpeicherMitHaltestellen(t, { llm: { anthropicApiKey: LLM_SCHLUESSEL_BEISPIEL } });
  if (!lage) return null;
  await lage.sql("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [KUNDE]);
  await lage.store.updateSettings(KUNDE, { allowSummaries: true });
  const { erzeugeTexte } = await import("../../src/anrufe/eingang.ts");
  return { ...lage, erzeugeTexte, sperren: await sperrAenderungen(t, lage.db.adresse) };
}

async function halteSpeichernAn(t, { db, sperren }) {
  const halter = await db.verbinden();
  await halter.query("BEGIN");
  await halter.query("LOCK TABLE zusammenfassung_uebersetzt IN SHARE MODE");
  const { rows } = await halter.query("SELECT pg_backend_pid() AS pid");
  const wartende = () => sperren.wartendeHinter(rows[0].pid);
  const angekommen = warteBis(t, { quellen: [sperren] }, async () => (await wartende())[0]);
  const weiter = () => halter.query("ROLLBACK");
  return {
    angekommen,
    weiter,
    scheitern: async () => {
      await halter.query("SELECT pg_cancel_backend($1)", [await angekommen]);
      await warteBis(t, { quellen: [sperren] }, async () => (await wartende()).length === 0);
      await weiter();
    },
  };
}

async function uebersetzungWirdGespeichert(t, lage) {
  const { id: callId } = lage.store.createCall({
    direction: "inbound",
    from: "+4915112340012",
    to: "+4930555000402",
    goal: "Termin",
    tenantId: KUNDE,
    provider: "telnyx",
  });
  await lage.store.persistCall(callId);
  const halt = await halteSpeichernAn(t, lage);
  const abruf = lage.erzeugeTexte(lage.store.texteErzeugt).ergebnisseIn({ tenantId: KUNDE, sprache: "de", anrufe: [eingehenderAnruf(callId)] });
  await bisAngehalten(halt, abruf);
  return { callId, halt, abruf };
}

function schalteAb({ store }, beimEnde = async () => null) {
  const wartetAufSchreiben = Promise.withResolvers();
  const lauf = { ende: null, wartetAufSchreiben: wartetAufSchreiben.promise };
  const abschalten = makeGracefulShutdown({
    httpServer: Object.assign(new EventEmitter(), { close() {} }),
    store,
    config: { server: { shutdownDrainTimeoutMs: 60_000 } },
    instanzTakt: { stoppen: async () => wartetAufSchreiben.resolve(), abmelden: async () => {} },
    exit: (code) => {
      lauf.ende ??= { code, gespeichert: beimEnde() };
    },
    log: () => {},
    logError: () => {},
  });
  lauf.beendet = abschalten("SIGTERM");
  return lauf;
}

const gespeicherteUebersetzungen = async ({ sql }, callId) =>
  (await sql("SELECT sprache, texte FROM zusammenfassung_uebersetzt WHERE call_id = $1", [callId])).rows;

test("Wird die Übersetzung eines Anrufergebnisses gerade gespeichert, wenn Hermes abschaltet", { timeout: 120_000 }, async (t) => {
  const lage = await starteUmgebung(t);
  if (!lage) return;

  await t.test("dann endet Hermes erst nach dem Speichern mit Code 0, und die Übersetzung steht in der Datenbank", FALL_GRENZE, async (t) => {
    const { callId, halt, abruf } = await uebersetzungWirdGespeichert(t, lage);

    const lauf = schalteAb(lage, () => gespeicherteUebersetzungen(lage, callId));
    await lauf.wartetAufSchreiben;
    await datenbankAntwortetWeiter(lage);
    const codeVorDemSpeichern = lauf.ende?.code ?? "läuft noch";
    await halt.weiter();
    await Promise.all([abruf, lauf.beendet]);

    assert.equal(codeVorDemSpeichern, "läuft noch", "Hermes endet, obwohl die Übersetzung noch nicht gespeichert ist");
    assert.equal(lauf.ende.code, 0);
    assert.deepEqual(await lauf.ende.gespeichert, [{ sprache: "de", texte: DEUTSCH }]);
  });

  await t.test("und das Speichern scheitert an der Datenbank, dann endet Hermes mit Code 1", FALL_GRENZE, async (t) => {
    const { halt, abruf } = await uebersetzungWirdGespeichert(t, lage);

    const lauf = schalteAb(lage);
    await lauf.wartetAufSchreiben;
    await halt.scheitern();
    await Promise.all([abruf, lauf.beendet]);

    assert.equal(lauf.ende.code, 1, "die Übersetzung ist verloren, aber Hermes meldet ein sauberes Ende");
  });
});
