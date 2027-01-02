import assert from "node:assert/strict";
import { test } from "node:test";

import { ANBIETER } from "../../src/anrufe/eingang.ts";
import { bisZeitpunkt } from "../../src/store/eingang.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { halteDatenbankAn, hermesImSelbenProzess } from "../gemeinsam/datenbank-stoerung.js";
import { bisDatenbankRuhig, legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const KUNDE = "t_spaet_bestaetigt";
const ANRUFER = "+12025557001";
const AUFBEWAHRUNG_TAGE = 30;
const TAG_MS = 86_400_000;
const ANTWORTFRIST_MS = 13_500;
const SPEICHERN_BESTAETIGEN = { tabelle: "call", bei: "INSERT" };

const zeitVergeht = (ms) => steuereTestUhr({ art: "vorstellen", ms });

test("Bestätigt die Datenbank das Speichern eines eingehenden Anrufs zu spät, bleibt er samt der Nummer des Anrufers 30 Tage gespeichert und wird danach gelöscht", { timeout: 60_000 }, async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const { store, db, runner } = await makePgTestStore({ mitHalt: true });
  await legeMandantAn(store, KUNDE);
  const gespeicherteAnrufer = async () => (await db.query("SELECT from_e164 FROM call WHERE tenant_id = $1", [KUNDE])).rows.map((zeile) => zeile.from_e164);
  const aufbewahrungslauf = () => store.pruneOldData(AUFBEWAHRUNG_TAGE, AUFBEWAHRUNG_TAGE);

  const bestaetigung = await halteDatenbankAn(t, hermesImSelbenProzess((text, werte) => db.query(text, werte)), SPEICHERN_BESTAETIGEN);
  const felder = { direction: "inbound", from: ANRUFER, to: "+12025553302", tenantId: KUNDE, provider: "telnyx" };
  const anlegen = assert.rejects(
    bisZeitpunkt(jetztMs() + ANTWORTFRIST_MS, () => store.beanspruecheEingehend({ felder, tenantId: KUNDE, weg: ANBIETER.ELEVENLABS })),
    { frist: true },
  );
  await bestaetigung.erreicht(t);
  zeitVergeht(ANTWORTFRIST_MS);
  await anlegen;
  await bestaetigung.beheben();
  await bisDatenbankRuhig(runner);

  zeitVergeht(AUFBEWAHRUNG_TAGE * TAG_MS);
  await aufbewahrungslauf();
  assert.deepEqual(await gespeicherteAnrufer(), [ANRUFER], "nach genau 30 Tagen ist der Anruf noch da");

  zeitVergeht(1);
  await aufbewahrungslauf();
  assert.deepEqual(await gespeicherteAnrufer(), [], "nach Ablauf der 30 Tage ist der Anruf gelöscht");
});
