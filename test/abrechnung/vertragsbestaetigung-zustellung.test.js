import { test } from "node:test";
import assert from "node:assert/strict";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { KAUF, VORFALL_ADRESSE, aboAngelegt, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const MINUTE_MS = 60 * 1000;
const SEKUNDE_MS = 1000;
const NACH_DER_RESERVIERUNG_MS = 5 * MINUTE_MS + SEKUNDE_MS;
const NACH_DEM_LAENGSTEN_ABSTAND_MS = 60 * MINUTE_MS + SEKUNDE_MS;
const BREVO_DOPPELSCHUTZ_MS = 15 * MINUTE_MS;
const KURZ_VOR_DEM_ALARM_MS = 59 * MINUTE_MS;
const UEBER_DIE_STUNDE_MS = 2 * MINUTE_MS;
const ALARM_PREFIX = "[Hermes] Kundenmail nicht zugestellt: ";
const KAUF_S = Date.UTC(2026, 11, 24, 23, 30) / 1000;
const VERMERKEN_DES_VERSANDS = /UPDATE\s+kundenmail\b[\s\S]*\bversendet_at\s*=/i;
const LAUF_AM = Date.UTC(2026, 0, 1, 11, 0);
const LETZTER_TAG_VOR_DER_FRIST = new Date(Date.UTC(2019, 11, 31, 11, 0));
const ERSTER_TAG_DER_FRIST = new Date(Date.UTC(2020, 0, 1, 11, 0));
const MINDESTLAENGE_SATZ = 20;

const bezahlterKauf = () => gekauftesAbo({ abgeschlossen: KAUF_S });
const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
const vertragsAlarme = (hermes) => hermes.alarme.filter((alarm) => String(alarm.prefix ?? "").startsWith(ALARM_PREFIX));

function uhrAnhalten() {
  steuereTestUhr({ art: "anhalten" });
}

function protokollMitschreiben(t) {
  const zeilen = [];
  for (const methode of ["log", "info", "warn", "error", "debug"]) {
    t.mock.method(console, methode, (...teile) => {
      zeilen.push(teile.map((teil) => (teil instanceof Error ? `${teil.name} ${teil.message} ${teil.code ?? ""}` : String(teil))).join(" "));
    });
  }
  return zeilen;
}

async function bezahltGekauft(hermes, abo = bezahlterKauf()) {
  await hermes.anmelden();
  hermes.anbieter.abos.push(abo);
  const antwort = await hermes.sende(aboAngelegt(abo));
  assert.equal(antwort.status, HTTP_OK, "Stripe bekommt 200");
  const zeilen = await hermes.zeilen();
  assert.equal(zeilen.length, 1, "Testaufbau: der Auftrag zur Vertragsbestätigung ist gespeichert");
  return zeilen[0];
}

async function einzigeZeile(hermes) {
  const zeilen = await hermes.zeilen();
  assert.equal(zeilen.length, 1, "genau eine Zeile in kundenmail");
  return zeilen[0];
}

function pruefeFreischaltung(hermes, kontoStatus) {
  assert.equal(kontoStatus, "active", "das Konto ist nach dem Kauf frei, auch wenn die Mail nicht hinausgeht");
  assert.ok(hermes.provisioniert.includes(KAUF.tenant), "der Nummernkauf ist beauftragt, auch wenn die Mail nicht hinausgeht");
}

function saetzeDerMail(text) {
  return text
    .split("\n")
    .map((zeile) => zeile.trim())
    .filter((zeile) => zeile.length >= MINDESTLAENGE_SATZ);
}

for (const { stoerung, beschreibung } of [
  { stoerung: "serverfehler", beschreibung: "Brevo antwortet 500" },
  { stoerung: "zeitueberschreitung", beschreibung: "Brevo antwortet nicht in der Frist" },
]) {
  test(`Nachversuch (${beschreibung}): Stripe, Konto und Nummernkauf laufen wie bei Erfolg; erst nach 5 Minuten versucht Hermes es wieder und schickt dann genau eine Mail mit dem gespeicherten Text und HTML`, { timeout: ZEITGRENZE_MS }, async (t) => {
    protokollMitschreiben(t);
    uhrAnhalten();
    await mitHermes(t, { abos: [] }, async (hermes) => {
      hermes.anbieter.brevoScheitert(stoerung);
      await bezahltGekauft(hermes);
      pruefeFreischaltung(hermes, await hermes.kontoStatus());

      await hermes.erste.lauf("kundenmail");
      assert.equal(hermes.anbieter.brevoAnfragen.length, 1, "der erste Lauf versucht den Versand einmal");
      assert.equal(hermes.mailsAnKunden().length, 0, "Testaufbau: der erste Versuch kommt nicht an");
      assert.equal((await einzigeZeile(hermes)).versendet_at, null, "der gescheiterte Versand ist nicht als versendet vermerkt");

      await hermes.erste.lauf("kundenmail");
      assert.equal(hermes.anbieter.brevoAnfragen.length, 1, "ein Lauf vor Ablauf der 5 Minuten versucht es nicht noch einmal");

      vorstellen(NACH_DER_RESERVIERUNG_MS);
      await hermes.erste.lauf("kundenmail");
      assert.equal(hermes.anbieter.brevoAnfragen.length, 2, "nach 5 Minuten versucht Hermes es selbst wieder");
      const mails = hermes.mailsAnKunden();
      assert.equal(mails.length, 1, "nach dem gelungenen Nachversuch hat der Kunde genau eine Vertragsbestätigung");
      const zeile = await einzigeZeile(hermes);
      assert.ok(zeile.versendet_at instanceof Date, "der Versand ist vermerkt");
      assert.equal(mails[0].text, zeile.text, "verschickt wird genau der gespeicherte Text");
      assert.ok(mails[0].html, "der Nachversuch geht auch als HTML hinaus");
      assert.equal(mails[0].html, zeile.html, "verschickt wird genau das gespeicherte HTML");

      vorstellen(NACH_DER_RESERVIERUNG_MS);
      await hermes.erste.lauf("kundenmail");
      assert.equal(hermes.anbieter.brevoAnfragen.length, 2, "nach dem Erfolg versucht Hermes es nicht noch einmal");
    });
  });
}

test("Kein Mailversand eingerichtet: Stripe bekommt 200, Konto und Nummernkauf laufen wie bei Erfolg, der Auftrag bleibt offen und meldet sich nach einer Stunde einmal als Betriebsalarm", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [], ohneMailversand: true }, async (hermes) => {
    const zeile = await bezahltGekauft(hermes);
    pruefeFreischaltung(hermes, await hermes.kontoStatus());

    await hermes.erste.lauf("kundenmail");
    assert.equal(hermes.anbieter.brevoAnfragen.length, 0, "ohne eingerichteten Versand geht keine Anfrage an Brevo");
    assert.equal((await einzigeZeile(hermes)).versendet_at, null, "der Auftrag bleibt offen");

    vorstellen(KURZ_VOR_DEM_ALARM_MS + UEBER_DIE_STUNDE_MS);
    await hermes.erste.lauf("kundenmail");
    const alarme = vertragsAlarme(hermes);
    assert.equal(alarme.length, 1, `eine Stunde nach der Freigabe kommt genau ein Alarm; alle Alarme: ${JSON.stringify(hermes.alarme.map((a) => a.prefix))}`);
    assert.ok(String(alarme[0].detail).includes(`id=${zeile.id}`), `der Alarm nennt die Zeile: ${alarme[0].detail}`);
  });
});

test("Alarm: ist eine freigegebene Bestätigung 60 Minuten nach der Freigabe nicht verschickt, kommt genau ein Betriebsalarm mit Zeile und Mandant, ohne Adresse und ohne Mailtext", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    hermes.anbieter.brevoScheitert(...Array.from({ length: 40 }, () => "serverfehler"));
    const { id } = await bezahltGekauft(hermes);
    await hermes.erste.lauf("kundenmail");

    vorstellen(KURZ_VOR_DEM_ALARM_MS);
    await hermes.erste.lauf("kundenmail");
    assert.equal(vertragsAlarme(hermes).length, 0, "59 Minuten nach der Freigabe kommt noch kein Alarm");

    vorstellen(UEBER_DIE_STUNDE_MS);
    await hermes.erste.lauf("kundenmail");
    const alarme = vertragsAlarme(hermes);
    assert.equal(alarme.length, 1, `nach mehr als 60 Minuten kommt genau ein Alarm; alle Alarme: ${JSON.stringify(hermes.alarme.map((a) => a.prefix))}`);
    const [{ prefix, detail }] = alarme;
    assert.equal(prefix, ALARM_PREFIX, "der Alarm hat den Betreff für nicht zugestellte Kundenmails");
    assert.ok(String(detail).includes(`id=${id}`), `der Alarm nennt die Zeile: ${detail}`);
    assert.ok(String(detail).includes("anlass=vertrag"), `der Alarm nennt den Anlass vertrag: ${detail}`);
    assert.ok(String(detail).includes(`tenant=${KAUF.tenant}`), `der Alarm nennt den Mandanten: ${detail}`);
    assert.ok(!String(detail).includes(KAUF.mail), "der Alarm nennt die Empfängeradresse nicht");
    assert.ok(!`${prefix}${detail}`.includes("Muster-Widerrufsformular"), "der Alarm enthält keinen Mailtext");

    for (let lauf = 0; lauf < 3; lauf += 1) {
      vorstellen(NACH_DER_RESERVIERUNG_MS);
      await hermes.erste.lauf("kundenmail");
    }
    assert.equal(vertragsAlarme(hermes).length, 1, "weitere Läufe lösen keinen zweiten Alarm aus");
    assert.equal(hermes.mailsAnKunden().length, 0, "Testaufbau: der Versand ist die ganze Zeit gescheitert");
  });
});

test("Better Stack: der Alarm zur nicht zugestellten Vertragsbestätigung kommt als genau ein Vorfall mit Kennung kundenmail:<Zeit>:<Hash>, Status alert und Zeile und Mandant im Text an", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    hermes.anbieter.brevoScheitert(...Array.from({ length: 40 }, () => "serverfehler"));
    const { id } = await bezahltGekauft(hermes);
    await hermes.erste.lauf("kundenmail");
    vorstellen(KURZ_VOR_DEM_ALARM_MS);
    await hermes.erste.lauf("kundenmail");
    assert.equal(hermes.anbieter.vorfaelle.length, 0, "59 Minuten nach der Freigabe geht noch kein Vorfall an Better Stack");

    vorstellen(UEBER_DIE_STUNDE_MS);
    const alarmZeit = new Date(jetztMs()).toISOString();
    await hermes.erste.lauf("kundenmail");
    assert.equal(hermes.anbieter.vorfaelle.length, 1, `nach mehr als 60 Minuten geht genau ein Vorfall an Better Stack: ${JSON.stringify(hermes.anbieter.vorfaelle)}`);
    const [{ adresse, koerper }] = hermes.anbieter.vorfaelle;
    assert.equal(adresse, VORFALL_ADRESSE, "der Vorfall geht an die konfigurierte Better-Stack-Adresse");
    assert.deepEqual(Object.keys(koerper).sort(), ["incident", "text"], `der Körper hat das Better-Stack-Format: ${JSON.stringify(koerper)}`);
    assert.equal(koerper.incident.status, "alert", "der Vorfall wird als Alarm gemeldet");
    const kennung = new RegExp(`^kundenmail:${alarmZeit.replaceAll(".", "\\.")}:[0-9a-f]{8}$`);
    assert.match(String(koerper.incident.id), kennung, "die Kennung beginnt mit kundenmail: und trägt die Zeit des Alarms und einen Hash");
    assert.ok(String(koerper.text).startsWith(ALARM_PREFIX), `der Text beginnt mit dem Betreff für nicht zugestellte Kundenmails: ${koerper.text}`);
    assert.ok(String(koerper.text).includes(`id=${id}`), `der Text nennt die Zeile: ${koerper.text}`);
    assert.ok(String(koerper.text).includes(`tenant=${KAUF.tenant}`), `der Text nennt den Mandanten: ${koerper.text}`);
    assert.ok(!String(koerper.text).includes(KAUF.mail), "der Vorfall nennt die Empfängeradresse nicht");

    for (let lauf = 0; lauf < 3; lauf += 1) {
      vorstellen(NACH_DER_RESERVIERUNG_MS);
      await hermes.erste.lauf("kundenmail");
    }
    assert.equal(hermes.anbieter.vorfaelle.length, 1, "weitere Läufe schicken keinen zweiten Vorfall");
  });
});

test("Alarm: ein Kauf mit noch offener Zahlung löst auch nach Stunden keinen Alarm aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await bezahltGekauft(hermes, gekauftesAbo({ status: "incomplete", abgeschlossen: KAUF_S }));
    await hermes.erste.lauf("kundenmail");
    for (let lauf = 0; lauf < 3; lauf += 1) {
      vorstellen(KURZ_VOR_DEM_ALARM_MS);
      await hermes.erste.lauf("kundenmail");
    }
    assert.equal(vertragsAlarme(hermes).length, 0, "ein nicht freigegebener Auftrag löst nie einen Alarm aus");
    assert.equal(hermes.anbieter.brevoAnfragen.length, 0, "Testaufbau: es geht keine Mail hinaus");
  });
});

test("Kein Empfänger: ohne Konto geht keine Mail hinaus, das Protokoll nennt nur id= und KEIN_EMPFAENGER, nach einer Stunde kommt genau ein Alarm, und mit hinterlegter Adresse geht die Mail ohne Eingriff hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const protokoll = protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const { id } = await bezahltGekauft(hermes);
    const adresseHinterlegen = await hermes.kontoAdresseEntfernen();

    await hermes.erste.lauf("kundenmail");
    assert.equal(hermes.anbieter.brevoAnfragen.length, 0, "ohne Empfänger geht keine Anfrage an Brevo");
    assert.equal((await einzigeZeile(hermes)).versendet_at, null, "der Auftrag bleibt offen");
    const kundenmailZeilen = protokoll.filter((zeile) => zeile.includes(`id=${id}`));
    assert.ok(kundenmailZeilen.some((zeile) => zeile.includes("KEIN_EMPFAENGER")), `das Protokoll nennt id=${id} und KEIN_EMPFAENGER: ${JSON.stringify(protokoll)}`);

    vorstellen(KURZ_VOR_DEM_ALARM_MS + UEBER_DIE_STUNDE_MS);
    await hermes.erste.lauf("kundenmail");
    assert.equal(vertragsAlarme(hermes).length, 1, `nach einer Stunde kommt genau ein Alarm; alle Alarme: ${JSON.stringify(hermes.alarme.map((a) => a.prefix))}`);

    await adresseHinterlegen();
    vorstellen(NACH_DEM_LAENGSTEN_ABSTAND_MS);
    await hermes.erste.lauf("kundenmail");
    const mails = hermes.mailsAnKunden();
    assert.equal(mails.length, 1, "sobald eine Adresse hinterlegt ist, geht die Vertragsbestätigung ohne Eingriff hinaus");
    assert.equal(mails[0].text, (await einzigeZeile(hermes)).text, "verschickt wird der gespeicherte Text");
    assert.equal(vertragsAlarme(hermes).length, 1, "es bleibt bei dem einen Alarm");
    assert.ok(protokoll.every((zeile) => !zeile.includes(KAUF.mail)), "keine Protokollzeile nennt die Adresse");
  });
});

test("Brevo: jede Anfrage zur selben Bestätigung trägt denselben Schlüssel gegen Doppelversand kundenmail-<id>, und die messageId aus der Antwort steht in kundenmail.anbieter_kennung", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    hermes.anbieter.brevoScheitert("serverfehler");
    const { id } = await bezahltGekauft(hermes);
    await hermes.erste.lauf("kundenmail");
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.erste.lauf("kundenmail");

    const anfragen = hermes.anbieter.brevoAnfragen;
    assert.equal(anfragen.length, 2, "Testaufbau: ein gescheiterter und ein gelungener Versuch");
    for (const anfrage of anfragen) {
      assert.equal(anfrage.schluessel, `kundenmail-${id}`, `der Body an Brevo enthält headers.IdempotencyKey = kundenmail-${id}`);
    }
    const [mail] = hermes.mailsAnKunden();
    assert.ok(mail, "Testaufbau: die Mail ist angekommen");
    assert.equal((await einzigeZeile(hermes)).anbieter_kennung, mail.messageId, "die messageId von Brevo ist als Nachweis gespeichert");
  });
});

test("Absturz nach der Annahme durch Brevo: scheitert das Vermerken des Versands, geht der Nachversuch innerhalb von 15 Minuten mit demselben Schlüssel hinaus, und der Kunde bekommt nur eine Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const { id } = await bezahltGekauft(hermes);
    hermes.schreibenScheitertEinmal(VERMERKEN_DES_VERSANDS);

    await hermes.erste.lauf("kundenmail");
    assert.equal(hermes.anbieter.brevoAnfragen.length, 1, "Testaufbau: Brevo hat die Mail angenommen");
    assert.equal((await einzigeZeile(hermes)).versendet_at, null, "Testaufbau: der Versand ist nicht vermerkt");

    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.erste.lauf("kundenmail");
    const [erste, zweite] = hermes.anbieter.brevoAnfragen;
    assert.ok(zweite, "Hermes versucht es nach dem Absturz selbst wieder");
    assert.ok(zweite.zeitMs - erste.zeitMs < BREVO_DOPPELSCHUTZ_MS, `der Nachversuch kommt innerhalb von 15 Minuten (${(zweite.zeitMs - erste.zeitMs) / MINUTE_MS} min)`);
    assert.equal(erste.schluessel, `kundenmail-${id}`, "der erste Versuch trägt den Schlüssel gegen Doppelversand");
    assert.equal(zweite.schluessel, erste.schluessel, "der Nachversuch trägt denselben Schlüssel");
    assert.equal(hermes.mailsAnKunden().length, 1, "der Kunde bekommt nur eine Vertragsbestätigung");
    const zeile = await einzigeZeile(hermes);
    assert.ok(zeile.versendet_at instanceof Date, "nach dem Nachversuch ist der Versand vermerkt");
    assert.equal(zeile.anbieter_kennung, hermes.mailsAnKunden()[0].messageId, "die Kennung der einen Mail ist gespeichert");
  });
});

test("Protokoll: bei Serverfehler, Zeitüberschreitung, Absturz beim Vermerken und überfälliger Bestätigung nennt keine Protokollzeile die Adresse oder einen Satz aus der Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  const protokoll = protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    hermes.anbieter.brevoScheitert("serverfehler", "zeitueberschreitung");
    await bezahltGekauft(hermes);
    await hermes.erste.lauf("kundenmail");
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.erste.lauf("kundenmail");
    vorstellen(KURZ_VOR_DEM_ALARM_MS);
    hermes.schreibenScheitertEinmal(VERMERKEN_DES_VERSANDS);
    await hermes.erste.lauf("kundenmail");
    vorstellen(NACH_DEM_LAENGSTEN_ABSTAND_MS);
    await hermes.erste.lauf("kundenmail");

    assert.equal(hermes.anbieter.brevoAnfragen.length, 4, "Testaufbau: alle vier Versuche sind gelaufen");
    assert.ok(protokoll.length > 0, "Testaufbau: die Fehler wurden protokolliert");
    const { text } = await einzigeZeile(hermes);
    assert.ok(text, "Testaufbau: der Mailtext ist gespeichert");
    for (const zeile of protokoll) {
      assert.ok(!zeile.includes(KAUF.mail), `die Protokollzeile nennt die Adresse: ${zeile}`);
      for (const satz of saetzeDerMail(text)) assert.ok(!zeile.includes(satz), `die Protokollzeile enthält Mailtext „${satz}“: ${zeile}`);
    }
  });
});

test("Löschen: ein Lauf am 01.01.2026 löscht den Nachweis vom 31.12.2019 und behält den vom 01.01.2020 (sechs volle Kalenderjahre)", { timeout: ZEITGRENZE_MS }, async (t) => {
  protokollMitschreiben(t);
  uhrAnhalten();
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await hermes.anmelden();
    for (const [abo, angelegt] of [["sub_loeschen_alt", LETZTER_TAG_VOR_DER_FRIST], ["sub_loeschen_frist", ERSTER_TAG_DER_FRIST]]) {
      await hermes.db.query(
        `INSERT INTO kundenmail (anlass, thema, tenant_id, abo_kennung, sprache, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab, empfaenger, betreff, text, versendet_at)
         VALUES ('vertrag', 'vertrag', $1, $2, 'de', $3, $3, $3, $3, $4, 'Vertragsbestätigung', 'Nachweis', $3)`,
        [KAUF.tenant, abo, angelegt, KAUF.mail],
      );
    }
    vorstellen(LAUF_AM - jetztMs());
    await hermes.erste.lauf("kundenmail");
    const uebrig = (await hermes.zeilen()).map((zeile) => zeile.abo_kennung);
    assert.deepEqual(uebrig, ["sub_loeschen_frist"], "nach dem Lauf steht nur noch der Nachweis vom 01.01.2020");
  });
});
