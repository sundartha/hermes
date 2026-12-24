import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { KARTE, echteKarte, fachlogikMuster, testZugangsMuster } from "../helpers/bausteinkarte.js";

const BETRIEB = "betrieb";
const EINGANG = "src/betrieb/eingang.ts";
const BREVO_MAIL = "src/betrieb/brevo-mail.js";
const LEBENSZEICHEN_REGELN = "src/betrieb/lebenszeichen-regeln.js";
const MAIL_UND_LEBENSZEICHEN = [BREVO_MAIL, "src/betrieb/smtp-mail.js", "src/betrieb/mail-boot-probe.js", "src/betrieb/lebenszeichen.js", LEBENSZEICHEN_REGELN];
const ANRUFPAUSE_FUER_ZURUECKROLLEN = "src/routes/intern-anrufpause.js";
const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const MCP_DATEI = "src/mcp/mcp-tools.js";
const FRUEHERER_BAUSTEIN = "mail";

const roh = echteKarte();
const karte = karteAus(roh);
const betrieb = roh.bausteine.find((eintrag) => eintrag.baustein === BETRIEB);

test("Betrieb-Eingang: der Baustein betrieb hat in der echten Karte genau den einen Eingang src/betrieb/eingang.ts", () => {
  assert.deepEqual(betrieb?.eingaenge, [EINGANG], `erwartet genau einen Eingang ${EINGANG}, bekommen: ${JSON.stringify(betrieb?.eingaenge)}`);
});

test("Betrieb-Eingang: einen eigenen Baustein mail gibt es nicht mehr, weder in bausteine noch in schichten", () => {
  assert.equal(roh.bausteine.some((eintrag) => eintrag.baustein === FRUEHERER_BAUSTEIN), false, `${KARTE} führt noch den Baustein ${FRUEHERER_BAUSTEIN}`);
  assert.equal(roh.schichten.flat().includes(FRUEHERER_BAUSTEIN), false, `${KARTE} führt ${FRUEHERER_BAUSTEIN} noch in schichten`);
});

test("Betrieb-Eingang: Mailversand und Lebenszeichen gehören zum Baustein betrieb", () => {
  const fremd = MAIL_UND_LEBENSZEICHEN.map((pfad) => `${pfad} → ${zuordnung(karte, pfad).baustein?.baustein}`).filter((eintrag) => !eintrag.endsWith(` → ${BETRIEB}`));
  assert.deepEqual(fremd, [], "diese Dateien gehören zu einem anderen Baustein");
});

test("Betrieb-Eingang: importiert eine MCP-Datei den Brevo-Versand direkt, meldet die Prüfung, dass er kein Eingang von betrieb ist", () => {
  const { eingaenge } = bausteinPruefung(karte, { dateien: [], importe: [{ von: MCP_DATEI, nach: BREVO_MAIL }] });
  const befund = eingaenge.filter((zeile) => zeile.includes(`${BREVO_MAIL} ist kein Eingang von ${BETRIEB}`));
  assert.equal(befund.length, 1, `erwartet einen Eingangs-Befund für ${MCP_DATEI} → ${BREVO_MAIL}, bekommen: ${JSON.stringify(eingaenge)}`);
});

test("Betrieb-Eingang: ein Import des Eingangs aus einer MCP-Datei ist kein Eingangs-Befund", () => {
  assert.deepEqual(bausteinPruefung(karte, { dateien: [], importe: [{ von: MCP_DATEI, nach: EINGANG }] }).eingaenge, []);
});

test("Betrieb-Eingang: Tests dürfen den Eingang importieren, aber keine der Mail- und Lebenszeichen-Dateien direkt", () => {
  const muster = testZugangsMuster(roh);
  assert.ok(muster.some((regel) => regel.test(EINGANG)), `testEingaenge in ${KARTE} nennt ${EINGANG} nicht`);
  const offen = MAIL_UND_LEBENSZEICHEN.filter((pfad) => muster.some((regel) => regel.test(pfad)));
  assert.deepEqual(offen, [], "testEingaenge öffnet diese Dateien am Eingang vorbei");
});

test("Betrieb-Eingang: die Lebenszeichen-Regeln bleiben als Fachlogik von betrieb direkt testbar", () => {
  assert.ok(fachlogikMuster(roh, BETRIEB).some((regel) => regel.test(LEBENSZEICHEN_REGELN)), `${LEBENSZEICHEN_REGELN} ist keine fachlogik von ${BETRIEB}`);
});

test("Betrieb-Eingang: Mail- und Lebenszeichen-Dateien liegen nur unter src/betrieb/, am alten Ort liegt nichts mehr, auch keine Weiterleitung", () => {
  const fehlen = MAIL_UND_LEBENSZEICHEN.filter((pfad) => !existsSync(join(WURZEL, pfad)));
  assert.deepEqual(fehlen, [], "diese Dateien fehlen unter src/betrieb/");
  const alteOrte = MAIL_UND_LEBENSZEICHEN.flatMap((pfad) => {
    const name = basename(pfad, ".js");
    return [`src/${name}.js`, `src/${name}.ts`];
  });
  assert.deepEqual(alteOrte.filter((pfad) => existsSync(join(WURZEL, pfad))), [], "am alten Ort liegt noch eine Datei");
});

test("Betrieb-Eingang: die Anrufpause-Route bleibt unter src/routes/, weil das Zurückrollen sie an diesem festen Pfad erkennt", () => {
  assert.ok(existsSync(join(WURZEL, ANRUFPAUSE_FUER_ZURUECKROLLEN)), `${ANRUFPAUSE_FUER_ZURUECKROLLEN} fehlt, das Zurückrollen erkennt die Anrufpause dann nicht`);
});
