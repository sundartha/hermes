import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pg from "pg";
import { fehlerausgabeVon, fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { gibSystemLeser, SYSTEM_LESER } from "../gemeinsam/system-leser.js";
import { neuePglite } from "../pglite-helfer.js";
import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
import { portalPoolOptionen } from "../../src/utils/pg-pool.ts";
import { config } from "../../src/config.ts";
import { makeConfigOverrides } from "../helpers.js";

const PORTAL_PLATZHALTER_ADRESSE = "postgres://portal-attrappe.invalid/hermes";
const { withConfig } = makeConfigOverrides(config);

function poolMitAbfrage(query) {
  return { connect: async () => ({ query, release: () => {} }), end: async () => {} };
}

const poolMitRolle = (rows) => poolMitAbfrage(async () => ({ rows }));

const ABGELEHNTE_ROLLEN = [
  { fall: "Superuser", rows: [{ is_su: "on", rolbypassrls: false }], grund: /superuser/i },
  { fall: "Rolle mit BYPASSRLS", rows: [{ is_su: "off", rolbypassrls: true }], grund: /bypassrls/i },
  { fall: "Superuser mit BYPASSRLS", rows: [{ is_su: "on", rolbypassrls: true }], grund: /superuser/i },
  { fall: "nicht auffindbare Rolle", rows: [], grund: /pg_roles/ },
];

for (const { fall, rows, grund } of ABGELEHNTE_ROLLEN) {
  test(`Portal-Pool: ${fall} -> der Start wird mit [F5] abgelehnt, sonst saehe ein Kunde fremde Daten`, async () => {
    await assert.rejects(
      () => createPortalRunner({ pool: poolMitRolle(rows) }),
      (fehler) => {
        assert.match(fehler.message, /\[F5\]/);
        assert.match(fehler.message, grund);
        return true;
      },
    );
  });
}

test("Portal-Pool: Rolle ohne Superuser und ohne BYPASSRLS -> kein Fehler", async () => {
  await assert.doesNotReject(() => createPortalRunner({ pool: poolMitRolle([{ is_su: "off", rolbypassrls: false }]) }));
});

test("T-P0-04: createPortalRunner connect-Fehler -> pool.end + throw (kein Pool-Leak)", async () => {
  let ended = false;
  const fakePool = {
    connect: async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:1");
    },
    end: async () => {
      ended = true;
    },
  };
  await assert.rejects(() => createPortalRunner({ pool: fakePool }), /ECONNREFUSED/);
  assert.equal(ended, true, "pool.end muss laufen, sonst leakt der Pool");
});

test("T-P0-04b: createPortalRunner Superuser-Assertion -> client.release + pool.end + throw", async () => {
  let released = false;
  let ended = false;
  const client = {
    query: async () => ({ rows: [{ is_su: "on", rolbypassrls: false }] }),
    release: () => {
      released = true;
    },
  };
  const fakePool = {
    connect: async () => client,
    end: async () => {
      ended = true;
    },
  };
  await assert.rejects(() => createPortalRunner({ pool: fakePool }), /\[F5\]/);
  assert.equal(released, true, "client.release muss laufen");
  assert.equal(ended, true, "pool.end muss laufen");
});

function makeFakePool() {
  let connectCount = 0;
  let workReleased = 0;
  const roleClient = {
    query: async () => ({ rows: [{ is_su: "off", rolbypassrls: false }] }),
    release: () => {},
  };
  const workClient = {
    query: async () => ({ rows: [] }),
    release: () => {
      workReleased += 1;
    },
  };
  const pool = {
    connect: async () => {
      connectCount += 1;
      return connectCount === 1 ? roleClient : workClient;
    },
    end: async () => {},
  };
  return { pool, workReleasedCount: () => workReleased };
}

test("S1-13a: withClient gibt den Rueckgabewert von fn durch UND released den Work-Client", async () => {
  const { pool, workReleasedCount } = makeFakePool();
  const runner = await createPortalRunner({ pool });
  const out = await runner.withClient(async () => "SENTINEL");
  assert.equal(out, "SENTINEL", "withClient muss await fn(...) zurueckgeben");
  assert.equal(workReleasedCount(), 1);
});

test("S1-13b: withClient released den Work-Client auch wenn fn wirft (finally-Garantie)", async () => {
  const { pool, workReleasedCount } = makeFakePool();
  const runner = await createPortalRunner({ pool });
  await assert.rejects(
    () =>
      runner.withClient(async () => {
        throw new Error("boom-in-fn");
      }),
    /boom-in-fn/,
  );
  assert.equal(workReleasedCount(), 1, "Work-Client muss trotz Wurf released werden");
});

test("B8-Portal: der Pool der Anmeldung loggt verlorene Leerlauf-Verbindungen statt den Prozess zu stuerzen", async (t) => {
  const echterPool = pg.Pool;
  t.after(() => {
    pg.Pool = echterPool;
  });
  pg.Pool = class PoolMitEreignissen extends EventEmitter {
    constructor(optionen) {
      super();
      this.optionen = optionen;
    }

    async connect() {
      return {
        query: async () => ({ rows: [{ is_su: "off", rolbypassrls: false }] }),
        release: () => {},
      };
    }
  };
  const runner = await withConfig("databaseUrl", PORTAL_PLATZHALTER_ADRESSE, () => createPortalRunner());
  assert.deepEqual(runner._pool.optionen, portalPoolOptionen(PORTAL_PLATZHALTER_ADRESSE));
  const zeilen = fehlerausgabeVon(() =>
    runner._pool.emit("error", new Error("terminating connection")),
  );
  assert.deepEqual(zeilen, ["[pool:portal] Verbindung im Leerlauf verloren: terminating connection"]);
});

test("Portal-Pool: echte Datenbankrolle app_user mit NOBYPASSRLS -> kein Fehler", async () => {
  const db = await neuePglite();
  await db.exec(`CREATE ROLE app_user NOLOGIN NOBYPASSRLS;`);
  await db.query(`SET ROLE app_user`);
  try {
    await assert.doesNotReject(() => createPortalRunner({ pool: poolMitAbfrage((t, p) => db.query(t, p)) }));
  } finally {
    await db.query(`RESET ROLE`);
  }
});

async function poolAlsMitgliedDerSystemrolle() {
  const db = await neuePglite();
  await db.exec("CREATE ROLE app_user NOLOGIN NOBYPASSRLS");
  await gibSystemLeser(db, "app_user");
  return { db, pool: poolMitAbfrage((text, werte) => db.query(text, werte)) };
}

test("Portal-Pool: Erbt die Datenbankrolle die Systemrolle, wird der Start mit [F5] abgelehnt, sonst sähe ein Kunde ohne Wechsel fremde Daten", async () => {
  const { db, pool } = await poolAlsMitgliedDerSystemrolle();
  await db.exec(`GRANT ${SYSTEM_LESER} TO app_user WITH INHERIT TRUE; SET ROLE app_user`);
  await assert.rejects(createPortalRunner({ pool }), (fehler) => {
    assert.match(fehler.message, /\[F5\]/);
    assert.ok(fehler.message.includes(SYSTEM_LESER), `die Meldung nennt ${SYSTEM_LESER}, war: ${fehler.message}`);
    return true;
  });
});

test("Portal-Pool: Darf die Datenbankrolle in die Systemrolle nur wechseln, ohne sie zu erben, startet der Pool", async () => {
  const { db, pool } = await poolAlsMitgliedDerSystemrolle();
  await db.exec("SET ROLE app_user");
  await assert.doesNotReject(createPortalRunner({ pool }));
});

function installierePortalPoolMitClients(t, clients) {
  const echterPool = pg.Pool;
  t.after(() => {
    pg.Pool = echterPool;
  });
  pg.Pool = class PortalPoolMitClients extends EventEmitter {
    async connect() {
      const client = clients.shift();
      this.emit("acquire", client);
      client.release = () => this.emit("release", undefined, client);
      return client;
    }
  };
}

function neuerPortalClient(abfrage) {
  const client = new EventEmitter();
  client.query = abfrage;
  return client;
}

const PORTAL_PRUEFUNG = async () => ({ rows: [{ is_su: "off", rolbypassrls: false }] });

test("Portal-Client: Verbindungsabbruch waehrend withClient meldet den Verlust und beendet nur die Abfrage", async (t) => {
  const arbeitsClient = neuerPortalClient(() => {
    arbeitsClient.emit("error", new Error("terminating connection"));
    return Promise.reject(new Error("Connection terminated"));
  });
  installierePortalPoolMitClients(t, [neuerPortalClient(PORTAL_PRUEFUNG), arbeitsClient]);
  const runner = await withConfig("databaseUrl", PORTAL_PLATZHALTER_ADRESSE, () => createPortalRunner());
  let abfrageFehler;
  const zeilen = await fehlerausgabeVonAsync(async () => {
    await runner.withClient((c) => c.query("SELECT 1", [])).catch((fehler) => (abfrageFehler = fehler));
  });
  assert.equal(abfrageFehler?.message, "Connection terminated");
  assert.deepEqual(zeilen, ["[pool:portal] Verbindungsfehler: terminating connection"]);
});

test("Portal-Client: nach dem Release haengt kein Fehlerhoerer mehr am Client", async (t) => {
  const arbeitsClient = neuerPortalClient(async () => ({ rows: [] }));
  installierePortalPoolMitClients(t, [neuerPortalClient(PORTAL_PRUEFUNG), arbeitsClient]);
  const runner = await withConfig("databaseUrl", PORTAL_PLATZHALTER_ADRESSE, () => createPortalRunner());
  let waehrend;
  await runner.withClient(async (c) => {
    waehrend = arbeitsClient.listenerCount("error");
    return c.query("SELECT 1", []);
  });
  assert.equal(waehrend, 1);
  assert.equal(arbeitsClient.listenerCount("error"), 0);
});
