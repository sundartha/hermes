import { test } from "node:test";
import assert from "node:assert/strict";
import { elevenlabsConvai, elevenlabsNummernKonto } from "../../src/elevenlabs/registry.ts";
import { speicherBereiche } from "../../src/store/eingang.js";
import { fristSignal, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abweichendeLeitung, sweepeLeitungen } from "../gemeinsam/trunk-sweep-lauf.js";
import { legeNummernAn, makePgTestStore, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const LISTE_FRIST_MS = 120_000;
const EINZELABRUF_FRIST_MS = 10_000;
const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const HTTP_UNAVAILABLE = 503;
const LISTE_PFAD = "/v1/convai/phone-numbers";
const LISTE = `GET ${LISTE_PFAD}`;
const BELEGT_AM = "2026-12-01T08:00:00.123Z";
const GEPRUEFT_AM = "2026-12-03T11:00:00.000Z";
const FINGERABDRUCK = "fp_vor_dem_start";
const BELEG_SQL = "SELECT el_inbound_trunk_belegt_at AS belegt_at, el_inbound_trunk_zugang_fp AS fingerabdruck FROM number WHERE id = $1";

const antwortet = (status, inhalt = { detail: "Text des Anbieters" }) => (res) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(inhalt));
const brichtAb = (res) => res.socket.destroy();
const schweigt = () => {};

steuereTestUhr({ art: "anhalten" });
const { store, db } = await makePgTestStore();

const abrufMitTestuhr = (url, { fristMs, ...optionen }) => fetch(url, { ...optionen, signal: fristSignal(fristMs) });

function leseclient(apiBase) {
  const zugang = { fetchImpl: abrufMitTestuhr, account: { apiBase, apiKey: "schluessel-trunk-frist" } };
  return {
    listPhoneNumbers: () => elevenlabsNummernKonto().listPhoneNumbers(zugang),
    fetchPhoneNumber: (phoneNumberId, optionen) => elevenlabsConvai().fetchPhoneNumber({ ...zugang, phoneNumberId, ...optionen }),
  };
}

let zaehler = 0;

async function belegteNummer(t) {
  zaehler += 1;
  const nummer = {
    id: `num_frist_${zaehler}`,
    tenantId: `t_trunk_frist_${zaehler}`,
    e164: `+1202557${String(zaehler).padStart(4, "0")}`,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
    providerAgentPhoneNumberId: `phnum_frist_${zaehler}`,
    elInboundTrunkBelegtAt: BELEGT_AM,
    elInboundTrunkZugangFp: FINGERABDRUCK,
  };
  await db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
  t.after(() => db.query("DELETE FROM number WHERE id = $1", [nummer.id]));
  return nummer;
}

async function pruefeLeitung(t, { nummer, beantworte, fristMs }) {
  const attrappe = await starteAnbieterServer(({ req, res, vermerke }) => {
    beantworte(res, req);
    vermerke(`${req.method} ${req.url}`);
  });
  t.after(() => attrappe.close());
  const { anfragen, ereignisse } = attrappe;
  let ergebnis = null;
  const lauf = sweepeLeitungen({ nummern: speicherBereiche(store).nummern, elRead: leseclient(attrappe.url), jetztIso: GEPRUEFT_AM }).then((fertig) => {
    ergebnis = fertig;
    ereignisse.emit("aenderung");
  });
  if (fristMs) {
    const erwarteteAnfragen = fristMs === LISTE_FRIST_MS ? 1 : 2;
    await warteBis(t, { quellen: [ereignisse] }, () => anfragen.length === erwarteteAnfragen || ergebnis !== null);
    assert.equal(ergebnis, null, "ohne Antwort wartet der Lauf auf die Frist");
    steuereTestUhr({ art: "vorstellen", ms: fristMs });
  }
  await lauf;
  const { rows: [beleg] } = await db.query(BELEG_SQL, [nummer.id]);
  return { ...ergebnis, anfragen, beleg: { belegtAm: new Date(beleg.belegt_at).toISOString(), fingerabdruck: beleg.fingerabdruck } };
}

const UNVERAENDERT = { belegtAm: BELEGT_AM, fingerabdruck: FINGERABDRUCK };

for (const { fall, status, beantworte, fristMs } of [
  { fall: "antwortet ElevenLabs auf die Nummernliste mit 429", status: "429", beantworte: antwortet(HTTP_TOO_MANY) },
  { fall: "antwortet ElevenLabs auf die Nummernliste mit 503", status: "503", beantworte: antwortet(HTTP_UNAVAILABLE) },
  { fall: "bricht die Verbindung beim Holen der Nummernliste ab", status: "fehler", beantworte: brichtAb },
  { fall: "kommt statt der Nummernliste etwas anderes zurück", status: "fehler", beantworte: antwortet(HTTP_OK) },
  { fall: "läuft das Holen der Nummernliste in die Frist", status: "timeout", beantworte: schweigt, fristMs: LISTE_FRIST_MS },
]) {
  test(`Bei der Leitungsprüfung ${fall}: Hermes ändert nichts an den Nummern, nennt status=${status}, und der Lauf gilt als gescheitert`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const nummer = await belegteNummer(t);

    const { zeilen, gescheitert, anfragen, beleg } = await pruefeLeitung(t, { nummer, beantworte, fristMs });

    assert.equal(gescheitert, true, "ohne Nummernliste zählt der Lauf nicht als Erfolg");
    assert.deepEqual(zeilen, [`[el-trunk] sweep uebersprungen grund=nummernliste status=${status}`]);
    assert.deepEqual(anfragen, [LISTE], "nach der gescheiterten Liste folgt keine weitere Anfrage");
    assert.deepEqual(beleg, UNVERAENDERT);
  });
}

for (const { fall, status, beantworte, fristMs } of [
  { fall: "antwortet ElevenLabs mit 503", status: "503", beantworte: antwortet(HTTP_UNAVAILABLE) },
  { fall: "bricht die Verbindung ab", status: "fehler", beantworte: brichtAb },
  { fall: "antwortet ElevenLabs nicht bis zur Frist", status: "timeout", beantworte: schweigt, fristMs: EINZELABRUF_FRIST_MS },
]) {
  test(`Beim Nachlesen einer auffälligen Nummer ${fall}: sie zählt als unbekannt statt als belegt, ihr Beleg bleibt stehen, das Protokoll nennt status=${status}, und der Lauf gilt als erledigt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const nummer = await belegteNummer(t);
    const kennung = nummer.providerAgentPhoneNumberId;
    const liste = antwortet(HTTP_OK, [{ phone_number_id: kennung, ...abweichendeLeitung(nummer.e164) }]);

    const { zeilen, gescheitert, anfragen, beleg } = await pruefeLeitung(t, {
      nummer,
      beantworte: (res, req) => (req.url === LISTE_PFAD ? liste(res) : beantworte(res)),
      fristMs,
    });

    assert.equal(gescheitert, false, "eine einzelne nicht lesbare Nummer lässt den Lauf nicht scheitern");
    assert.deepEqual(anfragen, [LISTE, `${LISTE}/${kennung}`]);
    assert.equal(zeilen.length, 2, zeilen.join(" | "));
    assert.match(zeilen[0], new RegExp(`abruf_fehler .*status=${status}$`));
    assert.match(zeilen[1], /sweep fertig aktiv=1 belegt=0 .*unbekannt=1 /);
    assert.deepEqual(beleg, UNVERAENDERT);
  });
}
