import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BEENDE_VERSUCH,
  ENDE_ANKER,
  nachlaufPolitikFuer,
  pollDarfWirken,
} from "../../src/elevenlabs/nachlauf-politik.ts";
import { spokenTimezoneName, timezoneHypothesisForNumber } from "../../src/elevenlabs/nanp-area-codes.ts";
import { callTimeContext, calleeTimezone, todayIn } from "../../src/elevenlabs/time-context.ts";

const HEUTE = {
  ankerNachziehen: true,
  beendeVersuch: "el",
  endeAnker: "jetzt",
  frischPruefenNachAbruf: false,
};
const INBOUND = {
  ankerNachziehen: false,
  beendeVersuch: "traeger",
  endeAnker: "carrier_ende",
  frischPruefenNachAbruf: true,
};
const OUTBOUND = INBOUND;
const IN_EL = "telnyx_inbound_el_convai";
const OUT_EL = "telnyx_outbound_el_convai";

test("Nachlauf-Politik: Werte der Konstanten und die Politik je Anruf", () => {
  assert.deepEqual({ ...BEENDE_VERSUCH }, { EL: "el", TRAEGER: "traeger" });
  assert.deepEqual({ ...ENDE_ANKER }, { JETZT: "jetzt", CARRIER_ENDE: "carrier_ende" });
  const faelle = [
    [{ costProfile: OUT_EL }, OUTBOUND],
    [{ costProfile: OUT_EL, answeredAt: "2026-01-01T00:00:00Z" }, OUTBOUND],
    [{ costProfile: OUT_EL, answeredAt: "2026-01-01T00:00:00Z", elFallbackAt: "x" }, OUTBOUND],
    [{ costProfile: IN_EL }, INBOUND],
    [{ costProfile: IN_EL, elevenlabsConversationId: "v" }, INBOUND],
    [{ costProfile: IN_EL, elFallbackAt: "x" }, INBOUND],
    [{ costProfile: "telnyx_inbound_budget" }, HEUTE],
    [{}, HEUTE],
    [undefined, HEUTE],
    [null, HEUTE],
  ];
  for (const [anruf, erwartet] of faelle) assert.partialDeepStrictEqual({ ...nachlaufPolitikFuer(anruf) }, erwartet, JSON.stringify(anruf));
});

test("Nachlauf-Politik: Abruf wirkt nur bei aktivem Anruf ohne Rueckfall", () => {
  const faelle = [
    [{ status: "active" }, true],
    [{ status: "active", costProfile: IN_EL }, true],
    [{ status: "active", costProfile: IN_EL, elevenlabsConversationId: "v" }, true],
    [{ status: "active", costProfile: OUT_EL, answeredAt: "t" }, true],
    [{ status: "active", costProfile: OUT_EL }, true],
    [{ status: "active", costProfile: IN_EL, elFallbackAt: "x" }, false],
    [{ status: "active", costProfile: OUT_EL, answeredAt: "t", elFallbackAt: "x" }, false],
    [{ status: "completed" }, false],
    [{ status: "completed", costProfile: IN_EL }, false],
    [{}, false],
    [undefined, false],
    [null, false],
  ];
  for (const [anruf, erwartet] of faelle) assert.equal(pollDarfWirken(anruf), erwartet, JSON.stringify(anruf));
});

const VORWAHLEN = {
  "America/New_York": "212 518 201 973 215 814 203 860 617 413 401 603 802 207 302 202 301 667 703 276 304 681 704 252 803 864 404 478 216 740 313 989 305 904 416 647 437 942 905 289 365 742 613 343 753 519 226 548 382 705 249 683 514 438 263 450 579 354 819 873 468",
  "America/Chicago": "312 618 414 920 612 507 515 712 314 417 501 870 504 985 601 662 205 334 214 405 580 402 531 913 316 204 431 584",
  "America/Denver": "303 719 801 435 505 575 307 406 780",
  "America/Phoenix": "602 520",
  "America/Los_Angeles": "213 530 206 509 503 971 702 725 604",
  "Pacific/Honolulu": "808",
};

test("Zonenvermutung: Vorwahlen der Staaten und Provinzen landen in ihrer Zone", () => {
  for (const [zone, liste] of Object.entries(VORWAHLEN))
    for (const vorwahl of liste.split(" ")) {
      assert.equal(timezoneHypothesisForNumber(`+1${vorwahl}5550143`), zone, vorwahl);
    }
});

const KANADISCHE_VORWAHLEN_OHNE_VERMUTUNG =
  "807 418 581 367 250 778 236 672 257 403 587 825 368 867 306 474 639 902 782 506 428 709 879";

test("Zonenvermutung: für diese kanadischen Vorwahlen vermutet Hermes keine Zone", () => {
  for (const vorwahl of KANADISCHE_VORWAHLEN_OHNE_VERMUTUNG.split(" "))
    assert.equal(timezoneHypothesisForNumber(`+1${vorwahl}5550147`), "", vorwahl);
});

test("Zonenvermutung: ohne Plus-Eins-Nummer oder bekannte Vorwahl bleibt sie leer", () => {
  for (const eingabe of ["+1999555014", "+44212555014", "12125550143", "+1", "", null, undefined, 12125550143, "+2125550143"])
    assert.equal(timezoneHypothesisForNumber(eingabe), "", String(eingabe));
  assert.equal(timezoneHypothesisForNumber("+1212"), "America/New_York");
  assert.equal(timezoneHypothesisForNumber("+12"), "");
  assert.equal(timezoneHypothesisForNumber("+121"), "");
  assert.equal(timezoneHypothesisForNumber("+1 212"), "");
});

test("Zonenname: gesprochener Name je Zone, unbekannte Zone bleibt unveraendert", () => {
  const tabelle = [
    ["America/New_York", "Eastern time"],
    ["America/Chicago", "Central time"],
    ["America/Denver", "Mountain time"],
    ["America/Phoenix", "Arizona time"],
    ["America/Los_Angeles", "Pacific time"],
    ["Pacific/Honolulu", "Hawaii time"],
    ["Europe/Berlin", "Europe/Berlin"],
  ];
  for (const [zone, name] of tabelle) assert.equal(spokenTimezoneName(zone), name);
});

test("Zeitkontext: Datum in der Zone des Auftraggebers, Vermutung nur ohne feste Zone", () => {
  const jetzt = () => new Date("2026-01-01T23:30:00.000Z");
  assert.equal(todayIn("Asia/Tokyo", jetzt), "Friday, 2 January 2026");
  assert.equal(todayIn("America/Los_Angeles", jetzt), "Thursday, 1 January 2026");
  const mitFesterZone = callTimeContext({ tenantTimezone: "Asia/Tokyo", callee: "+4915123456789", jetzt });
  assert.deepEqual(mitFesterZone, {
    ownerZone: "Asia/Tokyo",
    calleeZone: "Europe/Berlin",
    calleeZoneHypothesis: "",
    today: "Friday, 2 January 2026",
  });
  const nordamerika = callTimeContext({ tenantTimezone: "America/Los_Angeles", callee: "+15125550143", jetzt });
  assert.deepEqual(nordamerika, {
    ownerZone: "America/Los_Angeles",
    calleeZone: "",
    calleeZoneHypothesis: "America/Chicago",
    today: "Thursday, 1 January 2026",
  });
  assert.equal(calleeTimezone("+15125550143"), "");
  assert.equal(calleeTimezone(undefined), "");
});
