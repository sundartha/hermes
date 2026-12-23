import { test } from "node:test";
import assert from "node:assert/strict";

import {
  einstellungenNachladenVon,
  makePgStoreMitSperre,
  pgliteAlsRolleOhneSuperuser,
} from "../pg-helpers.js";

const NACHLADEN_FEHLER_LOG = "[pg] profil nachladen fehlgeschlagen:";
const LESEN = /FROM profile WHERE tenant_id/;
const KURZE_FRIST_MS = 60;
const GROSSZUEGIGE_FRIST_MS = 60_000;

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner, optionen) {
  const speicher = makePgStoreMitSperre(runner, optionen);
  await speicher.init();
  return Object.assign(speicher, {
    einstellungenNachladen: (tenantId) => einstellungenNachladenVon(speicher.load(), tenantId),
  });
}

const gemeinsam = await pgliteAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

async function zweiInstanzen(vorQuery, optionen = { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS }) {
  laufendeNummer += 1;
  const tenant = `profil-lesen-${laufendeNummer}`;
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQuery), optionen);
  return { a, b, tenant };
}

function tor() {
  let freigeben;
  const offen = new Promise((weiter) => (freigeben = weiter));
  return { offen, freigeben };
}

test("Kriterium 1: B liest nach dem Nachladen das Profil, das A gesetzt hat", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  assert.equal((await b.resolveProfile(tenant)).allowConsult, false);

  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();
  await b.einstellungenNachladen(tenant);

  assert.equal((await b.resolveProfile(tenant)).allowConsult, true);
  assert.deepEqual(Object.keys(b.listProfiles()).filter((id) => id === tenant), [tenant]);
});

test("Kriterium 2: B liest nach dem Nachladen den Standard, wenn A das Profil gelöscht hat", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();
  await b.einstellungenNachladen(tenant);
  assert.equal((await b.resolveProfile(tenant)).allowConsult, true);

  await a.deleteProfile(tenant);
  await a.drainFlushes();
  await b.einstellungenNachladen(tenant);

  assert.equal((await b.resolveProfile(tenant)).allowConsult, false);
  assert.equal(Object.keys(b.listProfiles()).includes(tenant), false);
});

test("Kriterium 3: nach dem Schreiben liest das Nachladen wieder", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await b.setProfile(tenant, { allowLookup: true });
  await b.drainFlushes();
  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();

  await b.einstellungenNachladen(tenant);

  assert.equal((await b.resolveProfile(tenant)).allowConsult, true);
  assert.equal((await b.resolveProfile(tenant)).allowLookup, true);
});

test("Kriterium 4: scheitert das Nachladen der Kopie, steht der Fehler im Log, der Aufrufer bekommt keinen, und resolveProfile liefert trotzdem den Stand der Datenbank", async (t) => {
  const zustand = { kaputt: false };
  const { a, b, tenant } = await zweiInstanzen((text) => {
    if (zustand.kaputt && LESEN.test(text)) throw new Error("Datenbank weg");
  });
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  await b.setProfile(tenant, { allowLookup: true });
  await b.drainFlushes();
  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();

  zustand.kaputt = true;
  await b.einstellungenNachladen(tenant);

  assert.equal((await b.resolveProfile(tenant)).allowLookup, true);
  assert.equal((await b.resolveProfile(tenant)).allowConsult, true, "B liest das Profil frisch, nicht aus der Kopie, die das Nachladen nicht erneuern konnte");
  assert.ok(
    fehlerausgabe.mock.calls.some(
      (aufruf) => aufruf.arguments[0] === NACHLADEN_FEHLER_LOG && aufruf.arguments[1] === "Datenbank weg",
    ),
  );
});

test("Kriterium 4: hängt das Nachladen der Kopie länger als die Frist, kehrt der Aufruf zurück, und resolveProfile liefert trotzdem den Stand der Datenbank", async (t) => {
  const haengt = tor();
  const zustand = { halten: false };
  const { a, b, tenant } = await zweiInstanzen(
    async (text) => {
      if (zustand.halten && LESEN.test(text)) await haengt.offen;
    },
    { einstellungenFristMs: KURZE_FRIST_MS },
  );
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();

  zustand.halten = true;
  await b.einstellungenNachladen(tenant);

  assert.equal((await b.resolveProfile(tenant)).allowConsult, true, "B liest das Profil frisch, nicht aus der Kopie, die das Nachladen nicht erneuern konnte");
  assert.ok(
    fehlerausgabe.mock.calls.some(
      (aufruf) => aufruf.arguments[0] === NACHLADEN_FEHLER_LOG && aufruf.arguments[1] === "Frist abgelaufen",
    ),
  );
  haengt.freigeben();
});

test("Kriterium 4: zwei Nachladen desselben Mandanten lesen nacheinander, nicht gleichzeitig", async () => {
  const lesen = tor();
  const zaehler = { laufend: 0, hoechstens: 0, gesamt: 0 };
  const { a, b, tenant } = await zweiInstanzen(async (text) => {
    if (!LESEN.test(text)) return;
    zaehler.gesamt += 1;
    zaehler.laufend += 1;
    zaehler.hoechstens = Math.max(zaehler.hoechstens, zaehler.laufend);
    await lesen.offen;
    zaehler.laufend -= 1;
  });
  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();

  const eins = b.einstellungenNachladen(tenant);
  const zwei = b.einstellungenNachladen(tenant);
  lesen.freigeben();
  await Promise.all([eins, zwei]);

  assert.equal(zaehler.hoechstens, 1);
  assert.equal(zaehler.gesamt, 2);
  assert.equal((await b.resolveProfile(tenant)).allowConsult, true);
});
