import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { gespraechslage } from "../../src/elevenlabs/gespraechslage.ts";
import { LOCALES } from "../../src/i18n/locales.ts";

const TEXTE = LOCALES.en.prompt.gespraechslage;

const OFFENLEGUNG = "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel.";
const BERLIN = { ownerZone: "Europe/Berlin", calleeZone: "Europe/Berlin", calleeZoneHypothesis: "" };
const ZONE_UNBEKANNT = { ownerZone: "Europe/Berlin", calleeZone: "", calleeZoneHypothesis: "" };

const lage = (abweichung = {}) =>
  gespraechslage({
    eingehend: false,
    owner: "Jonas Beispiel",
    callee: "+491737250000",
    ownerAmTelefon: false,
    pflichtsatz: OFFENLEGUNG,
    objective: "Termin vereinbaren",
    mandate: null,
    time: BERLIN,
    consultAllowed: false,
    lookupAllowed: false,
    ...abweichung,
  });

const AUSGEHEND = TEXTE.ausgehend({ owner: "Jonas Beispiel", callee: "+491737250000" });

describe("Der Agent erfährt, in welcher Zeitzone die angerufene Person lebt, wenn sie vom Auftraggeber abweicht", () => {
  const faelle = [
    {
      fall: "bekannte andere Zone: Er nennt bei Uhrzeiten die Zone dazu",
      eingabe: { time: { ownerZone: "Europe/Berlin", calleeZone: "Europe/London", calleeZoneHypothesis: "" } },
      situation: `${AUSGEHEND} ${TEXTE.zoneBekannt({ owner: "Jonas Beispiel", ownerZone: "Europe/Berlin", zone: "Europe/London" })}`,
    },
    {
      fall: "nur aus der Vorwahl vermutete Zone: Er fragt nach, bevor er eine Uhrzeit vereinbart",
      eingabe: { time: { ownerZone: "Europe/Berlin", calleeZone: "", calleeZoneHypothesis: "America/New_York" } },
      situation: `${AUSGEHEND} ${TEXTE.zoneVermutet({ owner: "Jonas Beispiel", ownerZone: "Europe/Berlin", zone: "America/New_York" })}`,
    },
    {
      fall: "unbekannte Zone: Er fragt danach, bevor er eine Uhrzeit vereinbart",
      eingabe: { time: ZONE_UNBEKANNT },
      situation: `${AUSGEHEND} ${TEXTE.zoneUnbekannt({ owner: "Jonas Beispiel", ownerZone: "Europe/Berlin" })}`,
    },
    { fall: "bekannte gleiche Zone: kein Satz zur Zeitzone", eingabe: { time: BERLIN }, situation: AUSGEHEND },
    {
      fall: "vermutete gleiche Zone: kein Satz zur Zeitzone",
      eingabe: { time: { ownerZone: "America/New_York", calleeZone: "", calleeZoneHypothesis: "America/New_York" } },
      situation: AUSGEHEND,
    },
    {
      fall: "eigene Nummer des Auftraggebers: kein Satz zur Zeitzone, auch wenn sie unbekannt ist",
      eingabe: { ownerAmTelefon: true, time: ZONE_UNBEKANNT },
      situation: TEXTE.ausgehendAnAuftraggeber({ owner: "Jonas Beispiel", pflichtsatz: OFFENLEGUNG }),
    },
    {
      fall: "eingehender Anruf: kein Satz zur Zeitzone, auch wenn sie unbekannt ist",
      eingabe: { eingehend: true, callee: "", time: ZONE_UNBEKANNT },
      situation: TEXTE.eingehend({ owner: "Jonas Beispiel" }),
    },
  ];
  for (const { fall, eingabe, situation } of faelle) {
    it(fall, () => assert.equal(lage(eingabe).situation, situation));
  }
});

describe("Der Agent darf genau das zusagen, was der Auftraggeber freigegeben hat", () => {
  const faelle = [
    {
      fall: "Spielraum und Ausweichlösung",
      mandate: { decide_freely: "Dienstag oder Mittwoch", fallback_order: "sonst Freitag" },
      mayAgree: "Dienstag oder Mittwoch sonst Freitag",
    },
    { fall: "nur Spielraum", mandate: { decide_freely: "Dienstag oder Mittwoch" }, mayAgree: "Dienstag oder Mittwoch" },
    { fall: "nur Ausweichlösung", mandate: { fallback_order: "sonst Freitag" }, mayAgree: "sonst Freitag" },
    { fall: "kein Mandat", mandate: null, mayAgree: TEXTE.keineZusage },
    { fall: "leeres Mandat", mandate: {}, mayAgree: TEXTE.keineZusage },
    { fall: "Mandat nur aus Leerzeichen", mandate: { decide_freely: "  ", fallback_order: " " }, mayAgree: TEXTE.keineZusage },
  ];
  for (const { fall, mandate, mayAgree } of faelle) {
    it(fall, () => assert.equal(lage({ mandate }).may_agree, mayAgree));
  }
});

const RUECKFRAGE_MOEGLICH = TEXTE.rueckfrageMoeglich({ owner: "Jonas Beispiel", nachschlagen: "unavailable" });
const RUECKFRAGE_UNMOEGLICH = `${TEXTE.rueckfrageUnmoeglich({ owner: "Jonas Beispiel" })} ${TEXTE.nurNachschlagen({ nachschlagen: "unavailable" })}`;

describe("Der Agent erfährt, was er bei einer offenen Frage tun kann, und bekommt nie eine Rückfrage versprochen, die nicht geht", () => {
  const faelle = [
    { fall: "Rückfrage möglich, Nachschlagen gesperrt", eingabe: { consultAllowed: true }, openPoints: RUECKFRAGE_MOEGLICH },
    {
      fall: "Rückfrage und Nachschlagen möglich",
      eingabe: { consultAllowed: true, lookupAllowed: true },
      openPoints: TEXTE.rueckfrageMoeglich({ owner: "Jonas Beispiel", nachschlagen: "available" }),
    },
    { fall: "Rückfrage und Nachschlagen gesperrt", eingabe: {}, openPoints: RUECKFRAGE_UNMOEGLICH },
    {
      fall: "Rückfrage gesperrt, Nachschlagen möglich",
      eingabe: { lookupAllowed: true },
      openPoints: `${TEXTE.rueckfrageUnmoeglich({ owner: "Jonas Beispiel" })} ${TEXTE.nurNachschlagen({ nachschlagen: "available" })}`,
    },
    {
      fall: "Rückfrage gesperrt und der Auftraggeber ist selbst am Telefon: Niemand soll ihm etwas ausrichten",
      eingabe: { ownerAmTelefon: true },
      openPoints: TEXTE.nurNachschlagen({ nachschlagen: "unavailable" }),
    },
    {
      fall: "Rückfrage gesperrt, der Auftraggeber ist selbst am Telefon, Nachschlagen möglich",
      eingabe: { ownerAmTelefon: true, lookupAllowed: true },
      openPoints: TEXTE.nurNachschlagen({ nachschlagen: "available" }),
    },
    {
      fall: "Rückfrage möglich und der Auftraggeber ist selbst am Telefon",
      eingabe: { ownerAmTelefon: true, consultAllowed: true },
      openPoints: RUECKFRAGE_MOEGLICH,
    },
    { fall: "Rückfrage als Text statt als Wahrheitswert gilt als gesperrt", eingabe: { consultAllowed: "true" }, openPoints: RUECKFRAGE_UNMOEGLICH },
    { fall: "Rückfrage ohne Angabe gilt als gesperrt", eingabe: { consultAllowed: undefined }, openPoints: RUECKFRAGE_UNMOEGLICH },
  ];
  for (const { fall, eingabe, openPoints } of faelle) {
    it(fall, () => assert.equal(lage(eingabe).open_points, openPoints));
  }
});

describe("Jede Angabe, die der Agent für seine Lage braucht, steht im Text", () => {
  const faelle = [
    {
      fall: "Anruf in eine bekannte andere Zone: beide Seiten und beide Zonen",
      eingabe: { time: { ownerZone: "Europe/Berlin", calleeZone: "Europe/London", calleeZoneHypothesis: "" } },
      feld: "situation",
      angaben: ["+491737250000", "Jonas Beispiel", "Europe/London", "Europe/Berlin"],
    },
    {
      fall: "Anruf in eine vermutete andere Zone: beide Zonen",
      eingabe: { time: { ownerZone: "Europe/Berlin", calleeZone: "", calleeZoneHypothesis: "America/New_York" } },
      feld: "situation",
      angaben: ["America/New_York", "Europe/Berlin"],
    },
    { fall: "Anruf in eine unbekannte Zone: die Zone des Auftraggebers", eingabe: { time: ZONE_UNBEKANNT }, feld: "situation", angaben: ["Europe/Berlin"] },
    { fall: "Anruf an die eigene Nummer: Name und Offenlegung", eingabe: { ownerAmTelefon: true }, feld: "situation", angaben: ["Jonas Beispiel", OFFENLEGUNG] },
    { fall: "eingehender Anruf: für wen er abnimmt", eingabe: { eingehend: true, callee: "" }, feld: "situation", angaben: ["Jonas Beispiel"] },
    { fall: "Rückfrage möglich: das Werkzeug dafür", eingabe: { consultAllowed: true }, feld: "open_points", angaben: ["get_consult", "look_up", "unavailable"] },
    { fall: "Rückfrage gesperrt: Nachschlagen ist gesperrt", eingabe: {}, feld: "open_points", angaben: ["look_up", "unavailable"] },
  ];
  for (const { fall, eingabe, feld, angaben } of faelle) {
    it(fall, () => {
      const text = lage(eingabe)[feld];
      assert.deepEqual(angaben.filter((angabe) => !text.includes(angabe)), [], `diese Angaben fehlen in: ${text}`);
    });
  }
});
