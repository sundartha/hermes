import assert from "node:assert/strict";
import { test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { warteBis } from "../pg-helpers.js";
import {
  gemessen,
  kundeMit,
  laufend,
  offeneTransaktionen,
  pruefeAufwand,
  starteAnrufansicht,
  uebersetzungLiegtVor,
  ZEIT,
  ZUSAMMENFASSUNG_DEUTSCH,
} from "./anrufansicht-auf-postgres.js";
import { deutschGespeichert, eingehenderAnruf } from "./uebersetzer-attrappe.js";

const START = { timeout: 240_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const HOECHSTENS_ANWEISUNGEN = 13;
const HOECHSTENS_MIT_WARTENDEM_UND_SPRACHE = 15;
const LISTE = "/api/state";
const LISTE_AUF_DEUTSCH = "/api/state?language=de&result_language=de";

const queuedJeAnruf = ({ calls }) => Object.fromEntries(calls.map(({ id, queued }) => [id, queued === true]));

async function langsameAnrufeKommenTrotzdem(t, hermes) {
  const { datenbank, verwaltung } = hermes;
  await t.test("Braucht die Datenbank vier Sekunden für die Anrufe, zeigt Hermes die Liste trotzdem", GRENZE, async (t) => {
    const abrufen = await kundeMit(hermes, { kunde: "t_langsame_anrufe", nummer: "+4930555000611", anrufe: [eingehenderAnruf("anruf_langsam")] });
    await verwaltung.query("BEGIN");
    t.after(() => verwaltung.query("ROLLBACK"));
    await verwaltung.query("LOCK TABLE call IN ACCESS EXCLUSIVE MODE");
    datenbank.anweisungen = [];
    steuereTestUhr({ art: "anhalten" });
    const abruf = abrufen(LISTE);
    await warteBis(t, { quellen: [datenbank] }, () => datenbank.anweisungen.some((sql) => /\bFROM call c\b/.test(sql)));
    steuereTestUhr({ art: "vorstellen", ms: 4000 });
    await verwaltung.query("ROLLBACK");

    const { status, text, body } = await abruf;
    assert.equal(status, HTTP_OK, text);
    assert.deepEqual(body.calls.map(({ id }) => id), ["anruf_langsam"]);
  });
}

test("Die Anrufliste und der Agentenstatus lesen in einer kurzen Transaktion", START, async (t) => {
  const hermes = await starteAnrufansicht(t);
  if (!hermes) return;
  const { datenbank, modell } = hermes;

  await t.test(`Ein Abruf mit laufendem Abo und laufendem Anruf stellt höchstens ${HOECHSTENS_ANWEISUNGEN} Anweisungen über eine Verbindung`, GRENZE, async () => {
    const kunde = "t_laufend";
    const abrufen = await kundeMit(hermes, { kunde, nummer: "+4930555000601", anrufe: [laufend({ id: "anruf_laufend", answeredAt: ZEIT })] });
    const messung = await gemessen(datenbank, () => abrufen(LISTE));
    assert.equal(messung.antwort.status, HTTP_OK, messung.antwort.text);
    const { calls, agent, tarifFehlt } = messung.antwort.body;
    assert.deepEqual(
      { anrufe: calls.map(({ id }) => id), nummer: agent.number, tarifFehlt },
      { anrufe: ["anruf_laufend"], nummer: "+4930555000601", tarifFehlt: false },
    );
    pruefeAufwand(messung, HOECHSTENS_ANWEISUNGEN);
  });

  await t.test(`Mit wartendem Anruf und schon gespeicherter Übersetzung sind es höchstens ${HOECHSTENS_MIT_WARTENDEM_UND_SPRACHE} Anweisungen über eine Verbindung`, GRENZE, async () => {
    const kunde = "t_wartend";
    const abrufen = await kundeMit(hermes, {
      kunde,
      nummer: "+4930555000602",
      anrufe: [eingehenderAnruf("anruf_uebersetzt"), laufend({ id: "anruf_im_gespraech", answeredAt: ZEIT }), laufend({ id: "anruf_wartet" })],
    });
    await uebersetzungLiegtVor(hermes, { kunde, callId: "anruf_uebersetzt" });
    const messung = await gemessen(datenbank, () => abrufen(LISTE_AUF_DEUTSCH));
    assert.equal(messung.antwort.status, HTTP_OK, messung.antwort.text);
    const { body } = messung.antwort;
    assert.deepEqual(queuedJeAnruf(body), { anruf_uebersetzt: false, anruf_im_gespraech: false, anruf_wartet: true }, "wartet auf eine freie Leitung");
    assert.equal(body.calls.find(({ id }) => id === "anruf_uebersetzt").summary, ZUSAMMENFASSUNG_DEUTSCH);
    pruefeAufwand(messung, HOECHSTENS_MIT_WARTENDEM_UND_SPRACHE);
  });

  await t.test("Während das Sprachmodell an einer Übersetzung arbeitet, ist keine Transaktion offen", GRENZE, async (t) => {
    const abrufen = await kundeMit(hermes, { kunde: "t_neu_uebersetzt", nummer: "+4930555000603", anrufe: [eingehenderAnruf("anruf_neu")] });
    modell.lage.gehalten = [];
    t.after(() => modell.freigeben());
    const abruf = abrufen(LISTE_AUF_DEUTSCH);
    await Promise.race([abruf, warteBis(t, { quellen: [modell.ereignisse] }, () => modell.lage.gehalten.length > 0)]);
    assert.equal(modell.lage.gehalten.length, 1, "Übersetzungen, auf die der Abruf gerade wartet");
    assert.deepEqual(await offeneTransaktionen(hermes), [], "offene Transaktionen und ihre letzte Anweisung");

    modell.freigeben();
    const { status, text, body } = await abruf;
    assert.equal(status, HTTP_OK, text);
    assert.deepEqual(body.calls.map(({ summary }) => summary), [ZUSAMMENFASSUNG_DEUTSCH]);
  });

  await t.test("Die Antwort nennt weder die E-Mail-Adresse noch die Kennung des Kundenkontos", GRENZE, async () => {
    const abrufen = await kundeMit(hermes, { kunde: "t_konto", nummer: "+4930555000604", anrufe: [] });
    const { status, text } = await abrufen(LISTE);
    assert.equal(status, HTTP_OK, text);
    assert.deepEqual(["t_konto@kunde.invalid", "sub_t_konto", "konten"].filter((wert) => text.includes(wert)), []);
  });

  await t.test("Sind alle Anrufe schon in der gewünschten Sprache, kommt die Liste auch, wenn die gespeicherten Übersetzungen nicht lesbar sind", GRENZE, async (t) => {
    const abrufen = await kundeMit(hermes, { kunde: "t_schon_deutsch", nummer: "+4930555000610", anrufe: [deutschGespeichert("anruf_deutsch")] });
    datenbank.stoerung = /\bFROM zusammenfassung_uebersetzt\b/;
    t.after(() => {
      datenbank.stoerung = null;
    });
    const { status, text, body } = await abrufen(LISTE_AUF_DEUTSCH);
    assert.equal(status, HTTP_OK, text);
    assert.deepEqual(
      body.calls.map(({ id, summary }) => ({ id, summary })),
      [{ id: "anruf_deutsch", summary: "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt." }],
    );
  });

  await langsameAnrufeKommenTrotzdem(t, hermes);

  for (const { lage, anweisung, kunde, nummer } of [
    { lage: "Sind die Einstellungen des Kunden nicht lesbar", anweisung: /\bJOIN settings\b/, kunde: "t_ohne_einstellungen", nummer: "+4930555000605" },
    { lage: "Sind die Anrufe nicht lesbar", anweisung: /\bFROM call c\b/, kunde: "t_ohne_anrufe", nummer: "+4930555000609" },
    { lage: "Sind die Leitungsplätze nicht lesbar", anweisung: /\bFROM leitungsplatz\b/, kunde: "t_ohne_plaetze", nummer: "+4930555000606" },
    { lage: "Sind die gespeicherten Übersetzungen nicht lesbar", anweisung: /\bFROM zusammenfassung_uebersetzt\b/, kunde: "t_ohne_uebersetzung", nummer: "+4930555000607" },
    { lage: "Lässt sich die Transaktion nicht abschließen", anweisung: /^COMMIT$/, kunde: "t_ohne_abschluss", nummer: "+4930555000608" },
  ]) {
    await t.test(`${lage}, meldet Hermes einen Fehler statt eines erfundenen Stands`, GRENZE, async (t) => {
      const uebersetzt = `anruf_uebersetzt_${kunde}`;
      const abrufen = await kundeMit(hermes, { kunde, nummer, anrufe: [eingehenderAnruf(uebersetzt), laufend({ id: `anruf_wartet_${kunde}` })] });
      await uebersetzungLiegtVor(hermes, { kunde, callId: uebersetzt });
      const vorher = await abrufen(LISTE_AUF_DEUTSCH);
      assert.equal(vorher.status, HTTP_OK, `Ausgangslage: ohne Störung antwortet Hermes, ${vorher.text}`);

      t.mock.method(console, "error", () => {});
      t.mock.method(console, "warn", () => {});
      datenbank.stoerung = anweisung;
      t.after(() => {
        datenbank.stoerung = null;
      });
      const { antwort, anweisungen } = await gemessen(datenbank, () => abrufen(LISTE_AUF_DEUTSCH));
      assert.ok(anweisungen.some((sql) => anweisung.test(sql)), "Ausgangslage: die Störung hat eine Anweisung getroffen");
      assert.equal(antwort.status, HTTP_SERVER_FEHLER, antwort.text);
    });
  }
});
