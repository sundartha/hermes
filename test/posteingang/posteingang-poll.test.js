import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const ZEITGRENZE = { timeout: 120_000 };
const EINGETRAGEN = "2026-08-21T10:00:00.000Z";
const BEGONNEN = "2026-08-21T09:00:00.000Z";
const GEHEIMER_FAKT = "GEHEIM-FACT";
const AUDIT_ZEILE = /\[audit\] inbox_poll ip=\S+ neu=1 rest=0$/m;

const macheKunde = (name, nummer) => ({
  tenantId: `t_poll_${name}`,
  identitaet: `sub-poll-${name}`,
  eintrag: `call_poll_${name}`,
  anrufer: `+491511234${nummer}`,
  anliegen: `Anliegen von ${name}`,
});

const KUNDEN = Object.freeze({
  zweimal: macheKunde("zweimal", "0001"),
  markierung: macheKunde("markierung", "0002"),
  extern: macheKunde("extern", "0003"),
  kundeA: macheKunde("kunde_a", "0004"),
  kundeB: macheKunde("kunde_b", "0005"),
  rueckschau: macheKunde("rueckschau", "0006"),
  felder: macheKunde("felder", "0007"),
  audit: macheKunde("audit", "0008"),
});

function anrufeVon({ tenantId, eintrag, anrufer, anliegen }) {
  const gemeinsam = { tenantId, status: "completed", startedAt: BEGONNEN, inboxEntryAt: null, inboxSeenAt: null };
  return [
    seedCall({
      ...gemeinsam,
      id: eintrag,
      direction: "inbound",
      from: anrufer,
      summary: anliegen,
      result: {
        outcome: "Rueckruf zugesagt",
        commitments: [],
        counterpartyCommitments: [],
        openPoints: [],
        nextSteps: [],
        facts: [GEHEIMER_FAKT],
      },
      inboxEntryAt: EINGETRAGEN,
    }),
    seedCall({ ...gemeinsam, id: `${eintrag}_ausgehend`, direction: "outbound" }),
    seedCall({ ...gemeinsam, id: `${eintrag}_ohne_eintrag`, direction: "inbound", from: anrufer }),
  ];
}

let srv;

before(async () => {
  const kunden = Object.values(KUNDEN);
  srv = await starteHermesAufPglite({
    env: { MULTI_TENANT: "true" },
    seed: seedState({
      tenants: kunden.map(({ tenantId, identitaet }) => ({ id: tenantId, status: "active", idpSubject: identitaet })),
      calls: kunden.flatMap(anrufeVon),
    }),
  });
});

after(() => srv?.stop());

const poll = (kunde, { headers = {}, body = {} } = {}) =>
  abrufMitFrist(`${srv.localUrl}/api/inbox/poll`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": kunde.identitaet, ...headers },
    body: JSON.stringify(body),
  });

async function abgerufen(kunde, body) {
  const antwort = await poll(kunde, { body });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

const kennungen = ({ entries }) => entries.map((eintrag) => eintrag.call_id);

async function gesehenAm({ eintrag }) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((anruf) => anruf.id === eintrag).inboxSeenAt;
}

test("Posteingang: der erste Abruf liefert nur den eingetragenen Anruf, der zweite ist leer", ZEITGRENZE, async () => {
  const erster = await abgerufen(KUNDEN.zweimal);
  assert.deepEqual(kennungen(erster), [KUNDEN.zweimal.eintrag]);
  assert.equal(erster.remaining, 0);
  assert.deepEqual(kennungen(await abgerufen(KUNDEN.zweimal)), []);
});

test("Posteingang: der Abruf speichert den Eintrag als gesehen", ZEITGRENZE, async () => {
  assert.equal(await gesehenAm(KUNDEN.markierung), null);
  await abgerufen(KUNDEN.markierung);
  assert.notEqual(await gesehenAm(KUNDEN.markierung), null);
});

test("Posteingang: ein weitergeleiteter Aufruf von aussen bekommt 403 und verbraucht keinen Eintrag", ZEITGRENZE, async () => {
  const antwort = await poll(KUNDEN.extern, { headers: { "x-forwarded-for": "1.2.3.4" } });
  assert.equal(antwort.status, HTTP_FORBIDDEN);
  assert.equal(await gesehenAm(KUNDEN.extern), null);
  assert.deepEqual(kennungen(await abgerufen(KUNDEN.extern)), [KUNDEN.extern.eintrag]);
});

test("Posteingang: jeder Kunde bekommt und markiert nur seine eigenen Eintraege", ZEITGRENZE, async () => {
  const { kundeA, kundeB } = KUNDEN;
  assert.deepEqual(kennungen(await abgerufen(kundeA)), [kundeA.eintrag]);
  assert.equal(await gesehenAm(kundeB), null, "der Abruf von A markiert keinen Eintrag von B");
  assert.deepEqual(kennungen(await abgerufen(kundeB)), [kundeB.eintrag]);
  assert.deepEqual(kennungen(await abgerufen(kundeB, { include_seen: true })), [kundeB.eintrag], "auch die Rueckschau zeigt B nichts von A");
});

test("Posteingang: die Rueckschau liefert Gesehenes erneut und laesst den Zeitpunkt stehen", ZEITGRENZE, async () => {
  await abgerufen(KUNDEN.rueckschau);
  const gesehen = await gesehenAm(KUNDEN.rueckschau);
  assert.notEqual(gesehen, null);
  assert.deepEqual(kennungen(await abgerufen(KUNDEN.rueckschau, { include_seen: true })), [KUNDEN.rueckschau.eintrag]);
  assert.equal(await gesehenAm(KUNDEN.rueckschau), gesehen);
});

test("Posteingang: die Antwort traegt das Ergebnis, aber kein Transkript, keine Fakten und keine internen Felder", ZEITGRENZE, async () => {
  const antwort = await abgerufen(KUNDEN.felder);
  const text = JSON.stringify(antwort);
  for (const verboten of ["transcript", "facts", GEHEIMER_FAKT, "evidence", "streamToken", "inboxEntryAt", "inboxSeenAt"]) {
    assert.ok(!text.includes(verboten), `Antwort verraet "${verboten}"`);
  }
  const [eintrag] = antwort.entries;
  for (const feld of ["outcome", "commitments", "counterparty_commitments", "open_points", "next_steps", "reached", "counterparty_answer", "summary_unavailable", "action_required"]) {
    assert.ok(feld in eintrag, `Feld ${feld} fehlt`);
  }
});

test("Posteingang: das Log nennt beim Abruf nur Zaehler, keine Rufnummer, keinen Inhalt und keine Anruf-Kennung", ZEITGRENZE, async (t) => {
  const { audit } = KUNDEN;
  const seit = srv.stdout.length;
  await abgerufen(audit);
  await srv.warteBis(t, () => AUDIT_ZEILE.test(srv.stdout.slice(seit)));
  for (const geheim of [audit.anrufer, audit.anliegen, audit.eintrag]) {
    assert.ok(!srv.stdout.includes(geheim), `Log verraet ${geheim}`);
  }
});
