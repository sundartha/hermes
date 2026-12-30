import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import { test } from "node:test";
import {
  legeDatenVerzeichnisAn,
  raeumeDatenVerzeichnisAuf,
  starteKind,
  stoppeKind,
  warteBereit,
} from "../../scripts/ausfallproben/hermes-kind.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE, echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { BEREIT_FRIST_MS } from "../../scripts/ausfallproben/schwellen.mjs";

const LOOPBACK = "127.0.0.1";
const EIGENE_KENNUNG = "eigenes-kind";
const FREMDE_KENNUNG = "fremdes-kind";
const OHNE_POSTGRES = `kein Postgres, uebersprungen (${POSTGRES_VARIABLE} fehlt)`;

async function mitHealthz(koerper, lauf) {
  const zaehler = { anfragen: 0 };
  const server = http.createServer((anfrage, antwort) => {
    if (anfrage.url !== "/healthz") {
      antwort.writeHead(404).end();
      return;
    }
    zaehler.anfragen += 1;
    antwort.writeHead(200, { "content-type": "application/json" }).end(koerper);
  });
  await new Promise((fertig) => server.listen(0, LOOPBACK, fertig));
  const kind = {
    url: `http://${LOOPBACK}:${server.address().port}`,
    kennung: EIGENE_KENNUNG,
    prozess: { exitCode: null },
  };
  try {
    return await lauf(kind, zaehler);
  } finally {
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
}

async function warteMitUhr(kind) {
  const uhr = { jetzt: 0 };
  const bereit = await warteBereit(kind, {
    jetzt: () => uhr.jetzt,
    pause: async (ms) => void (uhr.jetzt += ms),
  });
  return { bereit, uhr };
}

test("kind-bereit: ein 200 mit der Kennung eines fremden Kindes macht das Kind nach der Frist nicht bereit", async () => {
  await mitHealthz(JSON.stringify({ ok: true, instanz: FREMDE_KENNUNG }), async (kind) => {
    const { bereit, uhr } = await warteMitUhr(kind);
    assert.equal(bereit, false, "ein 200 eines fremden Kindes darf nicht als bereit gelten");
    assert.ok(uhr.jetzt >= BEREIT_FRIST_MS);
  });
});

test("kind-bereit: ein 200 ohne Feld instanz macht das Kind nach der Frist nicht bereit", async () => {
  await mitHealthz(JSON.stringify({ ok: true }), async (kind) => {
    const { bereit, uhr } = await warteMitUhr(kind);
    assert.equal(bereit, false, "ein 200 ohne Kennung darf nicht als bereit gelten");
    assert.ok(uhr.jetzt >= BEREIT_FRIST_MS);
  });
});

test("kind-bereit: ein 200 mit einem Koerper, der kein JSON ist, macht das Kind nach der Frist nicht bereit", async () => {
  await mitHealthz("ok", async (kind) => {
    const { bereit, uhr } = await warteMitUhr(kind);
    assert.equal(bereit, false, "ein 200 ohne JSON-Koerper darf nicht als bereit gelten");
    assert.ok(uhr.jetzt >= BEREIT_FRIST_MS);
  });
});

test("kind-bereit: ein 200 mit der eigenen Kennung macht das Kind nach genau einer Messung bereit", async () => {
  await mitHealthz(JSON.stringify({ ok: true, instanz: EIGENE_KENNUNG }), async (kind, zaehler) => {
    const { bereit } = await warteMitUhr(kind);
    assert.equal(bereit, true);
    assert.equal(zaehler.anfragen, 1);
  });
});

test("kind-bereit: zwei gestartete Kinder tragen verschiedene frische Kennungen und setzen sie als RENDER_INSTANCE_ID", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const datenbanken = [await echteDatenbank(t), await echteDatenbank(t)];
  const verzeichnisse = [legeDatenVerzeichnisAn(), legeDatenVerzeichnisAn()];
  const kinder = [];
  try {
    for (const [nummer, datenVerzeichnis] of verzeichnisse.entries())
      kinder.push(
        await starteKind({
          weicheUrl: "http://127.0.0.1:1",
          datenVerzeichnis,
          datenbankUrl: datenbanken[nummer].adresse,
        }),
      );
    const [erstes, zweites] = kinder;
    for (const kind of kinder) {
      assert.equal(typeof kind.kennung, "string", "jedes Kind traegt eine eigene Kennung");
      assert.ok(kind.kennung.length > 0);
      assert.notEqual(kind.kennung, os.hostname());
      assert.equal(kind.umgebung.RENDER_INSTANCE_ID, kind.kennung, "das Kind meldet seine Kennung als instanz");
    }
    assert.notEqual(erstes.kennung, zweites.kennung, "zwei Kinder tragen verschiedene Kennungen");
  } finally {
    for (const kind of kinder) await stoppeKind(kind);
    for (const datenVerzeichnis of verzeichnisse) raeumeDatenVerzeichnisAuf(datenVerzeichnis);
  }
});

test("kind-bereit: zwei gleichzeitig laufende Kinder holen sich je einen eigenen Port vom Betriebssystem und antworten dort mit ihrer Kennung", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const datenbanken = [await echteDatenbank(t), await echteDatenbank(t)];
  const verzeichnisse = [legeDatenVerzeichnisAn(), legeDatenVerzeichnisAn()];
  const kinder = [];
  try {
    for (const [nummer, datenVerzeichnis] of verzeichnisse.entries())
      kinder.push(
        await starteKind({
          weicheUrl: "http://127.0.0.1:1",
          datenVerzeichnis,
          datenbankUrl: datenbanken[nummer].adresse,
        }),
      );
    for (const kind of kinder) {
      assert.equal(kind.umgebung.PORT, "0", "Hermes bekommt keinen vorher gesuchten Port");
      assert.equal(await warteBereit(kind), true, kind.ausgabe.text);
    }
    const [erstes, zweites] = kinder;
    assert.notEqual(erstes.port, zweites.port);
    for (const kind of kinder) {
      assert.ok(Number.isInteger(kind.port) && kind.port > 0, `Port ${kind.port}`);
      const antwort = await abrufMitFrist(`http://${LOOPBACK}:${kind.port}/healthz`);
      assert.equal(antwort.status, 200);
      assert.equal((await antwort.json()).instanz, kind.kennung);
    }
  } finally {
    for (const kind of kinder) await stoppeKind(kind);
    for (const datenVerzeichnis of verzeichnisse) raeumeDatenVerzeichnisAuf(datenVerzeichnis);
  }
});
