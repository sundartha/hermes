import assert from "node:assert/strict";
import { test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { KAUF, aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE = { timeout: 180_000 };
const HTTP_OK = 200;
const MINUTE_MS = 60 * 1000;
const NACH_DER_RESERVIERUNG_MS = 5 * MINUTE_MS + 1000;
const UEBER_DIE_STUNDE_MS = 61 * MINUTE_MS;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const BETREFF = "Deine Zahlung hat nicht geklappt";
const ALARM_PRAEFIX = "[Hermes] Kundenmail nicht zugestellt: ";
const EMPFAENGER_SUCHEN = /\bFROM\s+account\s+WHERE\s+tenant_id\b/i;
const ZAHLUNG_ZEILEN = "SELECT id FROM kundenmail WHERE tenant_id = $1 AND thema = 'zahlung'";

const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
steuereTestUhr({ art: "anhalten" });

const abo = (weiteres = {}) => gekauftesAbo({ tarif: "business", abgeschlossen: KAUF_S, ...weiteres });
const offen = (rechnung) => abo({ status: "past_due", latest_invoice: rechnung });
const bezahlt = (rechnung) => abo({ latest_invoice: rechnung });

async function meldeAn(hermes, stand) {
  hermes.stripeMeldet([stand]);
  assert.equal((await hermes.sende(aboGeaendert(stand))).status, HTTP_OK, `Stripe bekommt 200 auf die Meldung ${stand.status}`);
}

async function proGekauft(hermes) {
  hermes.stripeMeldet([bezahlt("in_kauf")]);
  assert.equal((await hermes.sende(aboAngelegt(bezahlt("in_kauf")))).status, HTTP_OK, "Testaufbau: der Kauf wird angenommen");
  await hermes.kundenmailLauf();
}

const zahlungsmails = (hermes) => hermes.mailsAnKunden().filter(({ subject }) => subject === BETREFF);
const alarme = (hermes) => hermes.alarme.filter(({ prefix }) => prefix === ALARM_PRAEFIX).map(({ detail }) => detail);
const ohneProtokoll = (t) => ["error", "warn"].forEach((art) => t.mock.method(console, art, () => {}));

test("Zahlung kommt, während der Versandlauf die Zahlungsmail gerade vorbereitet: Stripe meldet active, nachdem die Zeile reserviert ist und bevor die Mail festgeschrieben wird; Brevo bekommt nichts, auch spätere Läufe schicken keine Zahlungsmail und alarmieren nicht", ZEITGRENZE, async (t) => {
  ohneProtokoll(t);
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await meldeAn(hermes, offen("in_1"));
    const [zeile] = (await hermes.db.query(ZAHLUNG_ZEILEN, [KAUF.tenant])).rows;
    assert.ok(zeile, "Testaufbau: der Ausfall liegt in der Ausgangsliste");
    let zahlungAngekommen = false;
    hermes.vorDemBefehlEinmal(EMPFAENGER_SUCHEN, async () => {
      await meldeAn(hermes, bezahlt("in_1"));
      zahlungAngekommen = true;
    });

    await hermes.kundenmailLaufOhneWarten();
    assert.equal(zahlungAngekommen, true, "Testaufbau: die Zahlung kam mitten im Versandlauf an");
    for (const ms of [NACH_DER_RESERVIERUNG_MS, UEBER_DIE_STUNDE_MS, NACH_DER_RESERVIERUNG_MS]) {
      vorstellen(ms);
      await hermes.kundenmailLaufOhneWarten();
    }

    const anfragen = hermes.anbieter.brevoAnfragen.filter(({ schluessel }) => schluessel === `kundenmail-${zeile.id}`);
    assert.deepEqual({ anfragen, mails: zahlungsmails(hermes), alarme: alarme(hermes) }, { anfragen: [], mails: [], alarme: [] });
  });
});

test("Zahlung kommt, während der Versandlauf die Zahlungsmail ablegen will, weil der Mandant kein Konto mehr hat: die Mail ist durch die Zahlung erledigt und löst keinen Alarm aus", ZEITGRENZE, async (t) => {
  ohneProtokoll(t);
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await meldeAn(hermes, offen("in_1"));
    await hermes.kontoAdresseEntfernen();
    let zahlungAngekommen = false;
    hermes.vorDemBefehlEinmal(EMPFAENGER_SUCHEN, async () => {
      await meldeAn(hermes, bezahlt("in_1"));
      zahlungAngekommen = true;
    });

    await hermes.kundenmailLaufOhneWarten();

    assert.equal(zahlungAngekommen, true, "der Lauf will die Mail ohne Konto ablegen, und genau davor kommt die Zahlung an");
    assert.deepEqual(alarme(hermes), [], "Alarme für die durch die Zahlung erledigte Mail");
  });
});
