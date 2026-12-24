import { test } from "node:test";
import assert from "node:assert/strict";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { fakeProvisioner } from "../helpers.js";
import { nummerZumKaufen } from "./kauf-hilfen.js";

const ARGS = { countryCode: "US", connectionId: "conn_1" };

test("happy path: search -> order -> active mit e164 + providerNumberId (kein configure)", async () => {
  const { kaufen, numberId } = await nummerZumKaufen();
  const prov = fakeProvisioner();
  const { number: result } = await kaufen({ provisioner: prov, opts: ARGS });
  assert.equal(result.status, NUMBER_STATUS.ACTIVE);
  assert.equal(result.e164, "+12025550101");
  assert.equal(result.providerNumberId, "num_ext_1");
  assert.deepEqual(prov.log, ["search:US", `order:+12025550101:hermes-${numberId}`]);
  assert.ok(!prov.log.some((l) => l.startsWith("configure")), "kein configure-Aufruf");
  assert.equal(prov.orderCalls.at(-1).connectionId, "conn_1");
});

test("search liefert nichts -> failed, KEIN Order, KEIN Release (kein Geld)", async () => {
  const { kaufen, nummer } = await nummerZumKaufen();
  const prov = fakeProvisioner({
    async searchNumbers() {
      return [];
    },
  });
  await assert.rejects(
    () => kaufen({ provisioner: prov, opts: ARGS }),
    /keine kaufbare Nummer/,
  );
  assert.equal((await nummer()).status, NUMBER_STATUS.FAILED);
  assert.ok(!prov.log.includes("release:num_ext_1"));
});

test("order wirft -> failed, KEIN Release (Kauf nicht zustande gekommen)", async () => {
  const { kaufen, nummer } = await nummerZumKaufen();
  const prov = fakeProvisioner({
    async orderNumber() {
      throw new Error("HTTP 402");
    },
  });
  await assert.rejects(
    () => kaufen({ provisioner: prov, opts: ARGS }),
    /HTTP 402/,
  );
  assert.equal((await nummer()).status, NUMBER_STATUS.FAILED);
  assert.ok(!prov.log.some((l) => l.startsWith("release")));
});

test("search liefert nichts -> die Fehlermeldung nennt das gesuchte Land", async () => {
  const { kaufen } = await nummerZumKaufen();
  const prov = fakeProvisioner({
    async searchNumbers() {
      return [];
    },
  });
  await assert.rejects(
    () => kaufen({ provisioner: prov, opts: ARGS }),
    { message: "provisionNumber: keine kaufbare Nummer fuer US verfuegbar" },
  );
});

test("Kauf mit Freigabe-Kennung im Auftrag: die Bestellung bekommt die Kennung mit", async () => {
  const { kaufen } = await nummerZumKaufen({ country: "CA" });
  const bestellungen = [];
  const prov = fakeProvisioner({
    async orderNumber(argumente) {
      bestellungen.push(argumente);
      return { e164: argumente.e164, providerNumberId: "num_ext_1" };
    },
  });

  const { number } = await kaufen({ provisioner: prov, opts: { countryCode: "CA", type: "local", freigabe: "rg_test_1" } });

  assert.equal(number.status, NUMBER_STATUS.ACTIVE);
  assert.equal(bestellungen.length, 1, "genau eine Bestellung");
  assert.equal(bestellungen[0].freigabe, "rg_test_1", "die Freigabe-Kennung erreicht die Bestellung bei Telnyx");
});
