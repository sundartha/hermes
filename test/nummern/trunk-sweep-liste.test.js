import assert from "node:assert/strict";
import { test } from "node:test";

import { passendeLeitung, sweepeLeitungen } from "../gemeinsam/trunk-sweep-lauf.js";
import { legeNummernAn, makePgTestStore } from "../pg-helpers.js";

const BELEGT_AM = "2026-12-01T08:00:00.000Z";
const GEPRUEFT_AM = "2026-12-03T11:00:00.000Z";
const BELEG_SQL = "SELECT el_inbound_trunk_belegt_at AS belegt_at FROM number WHERE id = $1";

const { store, db } = await makePgTestStore();

let zaehler = 0;

async function aktiveNummer(t, felder = {}) {
  zaehler += 1;
  const nummer = {
    id: `num_liste_${zaehler}`,
    tenantId: `t_trunk_liste_${zaehler}`,
    e164: `+1202558${String(zaehler).padStart(4, "0")}`,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
    providerAgentPhoneNumberId: `phnum_liste_${zaehler}`,
    ...felder,
  };
  await db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
  t.after(() => db.query("DELETE FROM number WHERE id = $1", [nummer.id]));
  return nummer;
}

const mitFrueheremBeleg = { elInboundTrunkBelegtAt: BELEGT_AM, elInboundTrunkZugangFp: "fp_frueher" };

const leitung = ({ providerAgentPhoneNumberId: kennung, e164 }, felder = {}) => ({
  phone_number_id: kennung,
  ...passendeLeitung(e164),
  outbound_trunk: { address: "sip.telnyx.test" },
  ...felder,
});

async function pruefe({ liste, einzeln = {} }) {
  const anfragen = [];
  const repariert = [];
  const ausgangGeschrieben = [];
  const { zeilen, gescheitert } = await sweepeLeitungen({
    nummern: store,
    elRead: {
      listPhoneNumbers: async () => {
        anfragen.push("Liste");
        return liste;
      },
      fetchPhoneNumber: async (kennung) => {
        anfragen.push(kennung);
        return einzeln[kennung];
      },
    },
    reparatur: {
      ensureInboundTrunk: async (nummer) => {
        repariert.push(nummer.id);
        return "belegt";
      },
      schreibeAusgang: async (nummer) => {
        ausgangGeschrieben.push(nummer.id);
        return false;
      },
    },
    jetztIso: GEPRUEFT_AM,
  });
  return { anfragen, repariert, ausgangGeschrieben, ergebniszeile: zeilen.at(-1), gescheitert };
}

async function belegtAm({ id }) {
  const { rows: [zeile] } = await db.query(BELEG_SQL, [id]);
  return zeile.belegt_at && new Date(zeile.belegt_at).toISOString();
}

test("Nennt die Liste zu einer Nummer keine Leitung, liest Hermes nur diese Nummer einmal nach; passt sie, bekommt sie einen Beleg und wird nicht repariert", async (t) => {
  const passende = await aktiveNummer(t);
  const auffaellige = await aktiveNummer(t);

  const { anfragen, repariert } = await pruefe({
    liste: [leitung(passende), leitung(auffaellige, { inbound_trunk: undefined })],
    einzeln: { [auffaellige.providerAgentPhoneNumberId]: leitung(auffaellige) },
  });

  assert.deepEqual(anfragen, ["Liste", auffaellige.providerAgentPhoneNumberId]);
  assert.deepEqual(repariert, []);
  assert.deepEqual([await belegtAm(passende), await belegtAm(auffaellige)], [GEPRUEFT_AM, GEPRUEFT_AM]);
});

test("Fehlt eine von zwei Nummern in der Liste, verliert nur sie ihren Beleg, ohne Nachfrage und ohne Reparatur", async (t) => {
  const gelistete = await aktiveNummer(t, mitFrueheremBeleg);
  const fehlende = await aktiveNummer(t, mitFrueheremBeleg);

  const { anfragen, repariert } = await pruefe({ liste: [leitung(gelistete)] });

  assert.deepEqual(anfragen, ["Liste"]);
  assert.deepEqual(repariert, []);
  assert.deepEqual([await belegtAm(gelistete), await belegtAm(fehlende)], [GEPRUEFT_AM, null]);
});

test("Ist die Liste leer, verliert jede Nummer ihren Beleg, ohne Nachfrage und ohne Reparatur", async (t) => {
  const eine = await aktiveNummer(t, mitFrueheremBeleg);
  const andere = await aktiveNummer(t, mitFrueheremBeleg);

  const { anfragen, repariert } = await pruefe({ liste: [] });

  assert.deepEqual(anfragen, ["Liste"]);
  assert.deepEqual(repariert, []);
  assert.deepEqual([await belegtAm(eine), await belegtAm(andere)], [null, null]);
});

test("Nennt die Liste eine Kennung als Zahl, erkennt Hermes die Nummer trotzdem und belegt sie ohne Nachfrage", async (t) => {
  const nummer = await aktiveNummer(t, { providerAgentPhoneNumberId: "12345" });

  const { anfragen } = await pruefe({ liste: [leitung(nummer, { phone_number_id: 12345 })] });

  assert.deepEqual(anfragen, ["Liste"]);
  assert.equal(await belegtAm(nummer), GEPRUEFT_AM);
});

test("Ist keine aktive Nummer bei ElevenLabs registriert, fragt Hermes dort nichts ab", async (t) => {
  const nummer = await aktiveNummer(t, { providerAgentPhoneNumberId: null });

  const { anfragen } = await pruefe({ liste: [] });

  assert.deepEqual(anfragen, []);
  assert.equal(await belegtAm(nummer), null);
});

const OHNE_RUFNUMMER = [
  ["bei ElevenLabs registriert", { e164: null }],
  ["auch nicht bei ElevenLabs registriert", { e164: null, providerAgentPhoneNumberId: null }],
];

for (const [was, felder] of OHNE_RUFNUMMER) {
  test(`Hat eine von zwei aktiven Nummern keine Rufnummer (${was}), geht der Lauf durch: Die andere wird geprueft, zu ihr selbst geht nichts an ElevenLabs, und ihr Beleg bleibt`, async (t) => {
    const passende = await aktiveNummer(t);
    const ohneRufnummer = await aktiveNummer(t, { ...mitFrueheremBeleg, ...felder });

    const { anfragen, repariert, ausgangGeschrieben, ergebniszeile, gescheitert } = await pruefe({
      liste: [leitung(passende), leitung(ohneRufnummer)],
    });

    assert.equal(
      ergebniszeile,
      "[el-trunk] sweep fertig aktiv=2 belegt=1 repariert=0 abweichung=0 unbekannt=0 ohne_registrierung=1 ohne_ausgang=2 ohne_beleg_endungen=ohne_rufnummer",
    );
    assert.equal(gescheitert, false);
    assert.deepEqual(anfragen, ["Liste"]);
    assert.deepEqual(repariert, []);
    assert.deepEqual(ausgangGeschrieben, [passende.id]);
    assert.deepEqual([await belegtAm(passende), await belegtAm(ohneRufnummer)], [GEPRUEFT_AM, BELEGT_AM]);
  });
}
