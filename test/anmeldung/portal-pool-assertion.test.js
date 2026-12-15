import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pg from "pg";
import { fehlerausgabeVon, fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { neuePglite } from "../pglite-helfer.js";
import { assertNoBypassRls, createPortalRunner } from "../../src/portal-pool.js";
import { portalPoolOptionen } from "../../src/utils/pg-pool.ts";
import { config } from "../../src/config.ts";
import { makeConfigOverrides } from "../helpers.js";

const PORTAL_PLATZHALTER_ADRESSE = "postgres://portal-attrappe.invalid/hermes";
const { withConfig } = makeConfigOverrides(config);

function stubClient(rows) {
  return { query: async () => ({ rows }) };
}

test("assertNoBypassRls: Superuser -> Error mit [F5] + Superuser", async () => {
  const client = stubClient([{ is_su: "on", rolbypassrls: false }]);
  await assert.rejects(
    () => assertNoBypassRls(client),
    (e) => {
      assert.match(e.message, /\[F5\]/);
      assert.match(e.message, /superuser/i);
      return true;
    },
  );
});

test("assertNoBypassRls: BYPASSRLS -> Error mit [F5] + bypassrls", async () => {
  const client = stubClient([{ is_su: "off", rolbypassrls: true }]);
  await assert.rejects(
    () => assertNoBypassRls(client),
    (e) => {
      assert.match(e.message, /\[F5\]/);
      assert.match(e.message, /bypassrls/i);
      return true;
    },
  );
});

test("assertNoBypassRls: non-superuser + NOBYPASSRLS -> kein Fehler", async () => {
  const client = stubClient([{ is_su: "off", rolbypassrls: false }]);
  await assert.doesNotReject(() => assertNoBypassRls(client));
});

test("assertNoBypassRls: Superuser + BYPASSRLS -> Superuser-Fehler zuerst", async () => {
  const client = stubClient([{ is_su: "on", rolbypassrls: true }]);
  await assert.rejects(() => assertNoBypassRls(client), /superuser/i);
});

test("assertNoBypassRls: leeres rows -> Error (fail-closed)", async () => {
  const client = stubClient([]);
  await assert.rejects(() => assertNoBypassRls(client));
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

test("assertNoBypassRls: PGlite NOLOGIN NOBYPASSRLS app_user -> kein Fehler", async () => {
  const db = await neuePglite();
  await db.exec(`CREATE ROLE app_user NOLOGIN NOBYPASSRLS;`);
  await db.query(`SET ROLE app_user`);
  try {
    const client = { query: (t, p) => db.query(t, p) };
    await assert.doesNotReject(() => assertNoBypassRls(client));
  } finally {
    await db.query(`RESET ROLE`);
  }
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
