import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { gespraechslage } from "../../src/elevenlabs/gespraechslage.ts";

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

const AUSGEHEND = "You called +491737250000 on behalf of Jonas Beispiel.";
const EIGENE_NUMMER = `You called Jonas Beispiel's own number, so you are speaking with Jonas Beispiel. Talk to them directly, by first name and informally, and ask them what only they can know. If someone else is on the line, first say word for word: "${OFFENLEGUNG}" Then carry on as in a normal call on behalf of Jonas Beispiel.`;
const EINGEHEND = "Someone is calling Jonas Beispiel and you answered.";

describe("Der Agent erfährt, in welcher Zeitzone die angerufene Person lebt, wenn sie vom Auftraggeber abweicht", () => {
  const faelle = [
    {
      fall: "bekannte andere Zone: Er nennt bei Uhrzeiten die Zone dazu",
      eingabe: { time: { ownerZone: "Europe/Berlin", calleeZone: "Europe/London", calleeZoneHypothesis: "" } },
      situation: `${AUSGEHEND} They are in the Europe/London time zone, Jonas Beispiel is in Europe/Berlin. Say which one you mean when you agree on a time.`,
    },
    {
      fall: "nur aus der Vorwahl vermutete Zone: Er fragt nach, bevor er eine Uhrzeit vereinbart",
      eingabe: { time: { ownerZone: "Europe/Berlin", calleeZone: "", calleeZoneHypothesis: "America/New_York" } },
      situation: `${AUSGEHEND} They are probably in the America/New_York time zone, Jonas Beispiel is in Europe/Berlin. Check that with them before you agree on a time.`,
    },
    {
      fall: "unbekannte Zone: Er fragt danach, bevor er eine Uhrzeit vereinbart",
      eingabe: { time: ZONE_UNBEKANNT },
      situation: `${AUSGEHEND} Their time zone is unknown, Jonas Beispiel is in Europe/Berlin. Ask for it before you agree on a time.`,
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
      situation: EIGENE_NUMMER,
    },
    {
      fall: "eingehender Anruf: kein Satz zur Zeitzone, auch wenn sie unbekannt ist",
      eingabe: { eingehend: true, callee: "", time: ZONE_UNBEKANNT },
      situation: EINGEHEND,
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
    { fall: "kein Mandat", mandate: null, mayAgree: "nothing." },
    { fall: "leeres Mandat", mandate: {}, mayAgree: "nothing." },
    { fall: "Mandat nur aus Leerzeichen", mandate: { decide_freely: "  ", fallback_order: " " }, mayAgree: "nothing." },
  ];
  for (const { fall, mandate, mayAgree } of faelle) {
    it(`${fall}: ${mayAgree}`, () => assert.equal(lage({ mandate }).may_agree, mayAgree));
  }
});

const RUECKFRAGE_MOEGLICH =
  "You are never stuck. get_consult tells you within seconds anything about Jonas Beispiel that is not written here, look_up (now unavailable) any public fact. When something is open, say in a few words that you are checking and call the tool straight away. Then pass the answer on in your own words and carry on.";
const RUECKFRAGE_UNMOEGLICH =
  "Jonas Beispiel cannot be reached during this call. When something is open, simply say that you will pass it on and Jonas Beispiel will get back to them, and carry on. They have the number. look_up (now unavailable) tells you any public fact.";

describe("Der Agent erfährt, was er bei einer offenen Frage tun kann, und bekommt nie eine Rückfrage versprochen, die nicht geht", () => {
  const faelle = [
    { fall: "Rückfrage möglich, Nachschlagen gesperrt", eingabe: { consultAllowed: true }, openPoints: RUECKFRAGE_MOEGLICH },
    {
      fall: "Rückfrage und Nachschlagen möglich",
      eingabe: { consultAllowed: true, lookupAllowed: true },
      openPoints:
        "You are never stuck. get_consult tells you within seconds anything about Jonas Beispiel that is not written here, look_up (now available) any public fact. When something is open, say in a few words that you are checking and call the tool straight away. Then pass the answer on in your own words and carry on.",
    },
    { fall: "Rückfrage und Nachschlagen gesperrt", eingabe: {}, openPoints: RUECKFRAGE_UNMOEGLICH },
    {
      fall: "Rückfrage gesperrt, Nachschlagen möglich",
      eingabe: { lookupAllowed: true },
      openPoints:
        "Jonas Beispiel cannot be reached during this call. When something is open, simply say that you will pass it on and Jonas Beispiel will get back to them, and carry on. They have the number. look_up (now available) tells you any public fact.",
    },
    {
      fall: "Rückfrage gesperrt und der Auftraggeber ist selbst am Telefon: Niemand soll ihm etwas ausrichten",
      eingabe: { ownerAmTelefon: true },
      openPoints: "look_up (now unavailable) tells you any public fact.",
    },
    {
      fall: "Rückfrage gesperrt, der Auftraggeber ist selbst am Telefon, Nachschlagen möglich",
      eingabe: { ownerAmTelefon: true, lookupAllowed: true },
      openPoints: "look_up (now available) tells you any public fact.",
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
