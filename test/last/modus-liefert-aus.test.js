import assert from "node:assert/strict";
import { test } from "node:test";

import { ALTER_COMMIT, ERSATZ_SERVER, MINUTE_MS, STAGING, WIE_BEI_RENDER } from "./modus-auslieferung.js";
import { ABGEBROCHEN, GRENZEN, KEINE_ANTWORT, LAST, NORMAL, pruefeOhneWerte, rufeAuf, starteRender, stelleHer, zugaengeFuer } from "./modus-welt.js";
import { statusAntwort } from "./staging-soll.js";
import { COMMIT } from "./staging-zugaenge.js";

const FRIST_MS = 20 * MINUTE_MS;
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_ZU_VIELE = 429;
const HTTP_SERVERFEHLER = 500;
const HTTP_NICHT_BEREIT = 503;
const NIE = Infinity;
const ZU_LAST = Object.freeze({ auftrag: { modus: "last", art: "kurz" }, start: NORMAL, ziel: LAST });
const ZU_GRENZEN = Object.freeze({ auftrag: { modus: "last", art: "grenzen" }, start: LAST, ziel: GRENZEN });
const ZU_NORMAL = Object.freeze({ auftrag: { modus: "normal" }, start: LAST, ziel: NORMAL });
const VON_GRENZEN_ZU_NORMAL = Object.freeze({ auftrag: { modus: "normal" }, start: GRENZEN, ziel: NORMAL });
const WECHSEL = Object.entries({ "in den Lastmodus": ZU_LAST, "in den Lastmodus für grenzen": ZU_GRENZEN, "in den Normalmodus": ZU_NORMAL, "von grenzen in den Normalmodus": VON_GRENZEN_ZU_NORMAL });
const BEIDE_MODI = Object.entries({ Lastmodus: ZU_LAST, Normalmodus: ZU_NORMAL });

const auftraegeAn = (render) => render.auftraege().map(({ dienst, commit }) => ({ dienst, commit }));
const auftrag = (dienst) => ({ dienst, commit: COMMIT });
const auftragUm = (render) => render.auftraege()[0]?.um ?? assert.fail("bei Render kam kein Auftrag zum Ausliefern an");
const NUR_STAGING = [auftrag(STAGING)];
const stagingAbfragen = ({ abgefragt }) => abgefragt.filter((adresse) => adresse.endsWith("/intern/status")).length;
const ohneVerbindung = () => {
  throw new TypeError("fetch failed");
};

function pruefeGruen({ fehler, ausgabe }) {
  assert.equal(fehler, undefined, `der Befehl endet grün, war: ${fehler?.message}`);
  pruefeOhneWerte(ausgabe);
}

function pruefeRot({ fehler, ausgabe }, ...muster) {
  assert.equal(fehler?.name, "LastlaufAbbruch", `der Befehl endet rot, war: ${fehler?.stack}`);
  assert.match(fehler.message, ABGEBROCHEN);
  assert.doesNotMatch(fehler.message, /\n/);
  for (const eines of muster) assert.match(fehler.message, eines);
  pruefeOhneWerte(ausgabe + fehler.message);
}

function pruefeZeit(ist, fruehestens, was) {
  assert.ok(ist >= fruehestens && ist <= fruehestens + MINUTE_MS, `${was}: erwartet ab ${fruehestens} ms und höchstens eine Minute später, war ${ist} ms`);
}

for (const [name, { auftrag: verlangt, start, ziel }] of WECHSEL) {
  test(`Umstellen ${name}: ausgeliefert wird genau einmal, mit dem Commit des Laufs und erst nach der letzten Änderung`, async (t) => {
    const render = await starteRender(t, { start, commit: ALTER_COMMIT, zeiten: WIE_BEI_RENDER });
    pruefeGruen(await stelleHer(render, verlangt));
    assert.deepEqual(auftraegeAn(render), NUR_STAGING);
    assert.notEqual(render.aenderungen().length, 0);
    assert.deepEqual(render.aenderungenVorDemAuftrag(), render.aenderungen());
    assert.deepEqual(render.stand(), ziel);
  });
}

for (const [name, sicht] of [
  ["die alte Instanz läuft und antwortet noch", {}],
  ["die alte Instanz antwortet noch, Render zählt sie aber nicht mehr", { alteZaehlt: false }],
  ["die alte Instanz läuft bei Render noch, antwortet aber nicht mehr", { alteAntwortet: false }],
]) {
  test(`Umstellen mit dem Commit, der schon läuft: ${name}, dann wartet der Befehl, bis sie weg ist`, async (t) => {
    for (const { auftrag: verlangt, start } of [ZU_LAST, ZU_NORMAL]) {
      const render = await starteRender(t, { start, zeiten: WIE_BEI_RENDER, ...sicht });
      const lauf = await stelleHer(render, verlangt);
      pruefeGruen(lauf);
      pruefeZeit(lauf.endeUm - auftragUm(render), WIE_BEI_RENDER.bauMs + WIE_BEI_RENDER.alteMs, "fertig nach dem Auftrag");
    }
  });
}

for (const [name, sicht] of [
  ["antworten die alten Instanzen noch", {}],
  ["laufen die alten Instanzen noch, antworten aber nicht mehr", { alteAntwortet: false }],
]) {
  test(`Umstellen für grenzen: der Befehl wartet, bis zwei neue Instanzen laufen, und zählt keine alte mit (nach dem Deploy ${name})`, async (t) => {
    for (const start of [LAST, NORMAL]) {
      const render = await starteRender(t, { start, zeiten: WIE_BEI_RENDER, ...sicht });
      const lauf = await stelleHer(render, ZU_GRENZEN.auftrag);
      pruefeGruen(lauf);
      pruefeZeit(lauf.endeUm - auftragUm(render), WIE_BEI_RENDER.bauMs + WIE_BEI_RENDER.nacheinanderMs, "fertig nach dem Auftrag");
    }
  });
}

test("Umstellen: war nur LLM_MODEL falsch, das Staging nicht meldet, wartet der Befehl trotzdem auf seinen Deploy", async (t) => {
  const start = { ...LAST, werte: { ...LAST.werte, LLM_MODEL: "erfundenes-modell" } };
  const render = await starteRender(t, { start, zeiten: WIE_BEI_RENDER });
  const lauf = await stelleHer(render, ZU_LAST.auftrag);
  pruefeGruen(lauf);
  assert.deepEqual(auftraegeAn(render), NUR_STAGING);
  assert.ok(lauf.endeUm - auftragUm(render) >= WIE_BEI_RENDER.bauMs, "vorher läuft Staging noch mit dem falschen Modell");
});

test("Umstellen: lassen sich Render und Staging während des Wartens zwei Minuten lang nicht lesen, wartet der Befehl weiter und endet grün", async (t) => {
  const seitAuftrag = { um: NIE };
  const gestoert = (jetzt) => jetzt >= seitAuftrag.um && jetzt < seitAuftrag.um + 2 * MINUTE_MS;
  const stoerung = (anfrage, { jetzt, auftraege }) => {
    if (auftraege.length > 0) seitAuftrag.um = auftraege[0].um;
    return anfrage.startsWith("GET ") && gestoert(jetzt) ? [HTTP_SERVERFEHLER, {}] : undefined;
  };
  const status = ({ jetzt }) => (gestoert(jetzt) ? ohneVerbindung() : undefined);
  for (const { auftrag: verlangt, start } of [ZU_LAST, ZU_NORMAL]) {
    seitAuftrag.um = NIE;
    const render = await starteRender(t, { start, stoerung, status });
    pruefeGruen(await stelleHer(render, verlangt));
    assert.deepEqual(auftraegeAn(render), NUR_STAGING);
  }
});

const datenbankFehlt = ({ stand }) => statusAntwort({ ...stand, status: HTTP_NICHT_BEREIT, datenbank: false });

for (const [name, { auftrag: verlangt, ziel }] of WECHSEL) {
  for (const [antwort, status] of [["HTTP 200", undefined], ["HTTP 503, weil nur die Datenbank fehlt", datenbankFehlt]]) {
    test(`Umstellen ${name}: gelten die Werte schon bei Render und auf Staging (${antwort}), wird nichts geändert und nichts ausgeliefert, auch bei einem anderen Commit`, async (t) => {
      const render = await starteRender(t, { start: ziel, commit: ALTER_COMMIT, status, ersatz: { commit: ALTER_COMMIT } });
      const lauf = await stelleHer(render, verlangt);
      pruefeGruen(lauf);
      assert.deepEqual(render.aenderungen(), []);
      assert.deepEqual(render.auftraege(), []);
      assert.equal(lauf.endeUm, 0, "der Befehl wartet auf nichts");
      assert.notEqual(stagingAbfragen(render), 0, "Staging wurde nach seinen Werten gefragt");
    });
  }

  test(`Umstellen ${name}: stimmt bei Render alles, Staging meldet aber noch die alten Werte, wird ohne weitere Änderung ausgeliefert`, async (t) => {
    const render = await starteRender(t, { start: ziel, laeuft: ziel === LAST ? GRENZEN : LAST, zeiten: WIE_BEI_RENDER });
    const lauf = await stelleHer(render, verlangt);
    pruefeGruen(lauf);
    assert.deepEqual(render.aenderungen(), []);
    assert.deepEqual(auftraegeAn(render), NUR_STAGING);
    assert.ok(lauf.endeUm - auftragUm(render) >= WIE_BEI_RENDER.bauMs);
  });
}

test("Umstellen: läuft auf Staging ein Stand, der seine Grenzwerte noch nicht meldet, wird ausgeliefert", async (t) => {
  for (const { auftrag: verlangt, ziel } of [ZU_LAST, ZU_NORMAL]) {
    const status = ({ stand }) => (stand.commit === ALTER_COMMIT ? Response.json({ datenbank: true, commit: ALTER_COMMIT }) : undefined);
    const render = await starteRender(t, { start: ziel, commit: ALTER_COMMIT, status });
    pruefeGruen(await stelleHer(render, verlangt));
    assert.deepEqual(auftraegeAn(render), NUR_STAGING);
  }
});

const NICHT_LESBAR = Object.entries({
  "keine Antwort": ohneVerbindung,
  "HTTP 429": () => Response.json({ error: "rate_limited" }, { status: HTTP_ZU_VIELE }),
  "HTTP 401": () => Response.json({ error: "unauthorized" }, { status: HTTP_NICHT_ANGEMELDET }),
  "HTTP 200 ohne JSON": () => new Response("<html></html>", { headers: { "content-type": "text/html" } }),
});

for (const [name, unlesbar] of NICHT_LESBAR) {
  test(`Umstellen: stimmt alles und antwortet Staging nur einmal nicht lesbar (${name}), liest der Befehl noch einmal und liefert nicht aus`, async (t) => {
    for (const { auftrag: verlangt, ziel } of [ZU_LAST, ZU_NORMAL]) {
      const render = await starteRender(t, { start: ziel, status: ({ abruf }) => (abruf === 1 ? unlesbar() : undefined) });
      pruefeGruen(await stelleHer(render, verlangt));
      assert.deepEqual(render.auftraege(), []);
      assert.deepEqual(render.aenderungen(), []);
      assert.ok(stagingAbfragen(render) > 1, "nach der nicht lesbaren Antwort wird Staging noch einmal gefragt");
    }
  });

  test(`Umstellen: stimmt alles bei Render, bleibt Staging aber länger als eine Minute nicht lesbar (${name}), wird ausgeliefert, und meldet Staging danach die Werte, endet der Befehl grün`, async (t) => {
    for (const { auftrag: verlangt, ziel } of [ZU_LAST, ZU_NORMAL]) {
      let ausgeliefert = false;
      const stoerung = (anfrage) => {
        ausgeliefert ||= anfrage.startsWith("POST ");
      };
      const render = await starteRender(t, { start: ziel, stoerung, status: () => (ausgeliefert ? undefined : unlesbar()) });
      pruefeGruen(await stelleHer(render, verlangt));
      assert.deepEqual(auftraegeAn(render), NUR_STAGING);
      assert.deepEqual(render.aenderungen(), []);
      assert.ok(auftragUm(render) > MINUTE_MS, `ausgeliefert wird erst nach mehr als einer Minute, war ${auftragUm(render)} ms`);
    }
  });

  test(`Umstellen: bleibt Staging auch nach dem Ausliefern nicht lesbar (${name}), endet der Befehl 20 Minuten nach dem Auftrag rot`, async (t) => {
    for (const { auftrag: verlangt, ziel } of [ZU_LAST, ZU_NORMAL]) {
      const render = await starteRender(t, { start: ziel, status: unlesbar });
      const lauf = await stelleHer(render, verlangt);
      pruefeRot(lauf, /hermes-staging/);
      assert.deepEqual(auftraegeAn(render), NUR_STAGING);
      pruefeZeit(lauf.endeUm - auftragUm(render), FRIST_MS, "rot nach dem Auftrag");
    }
  });
}

test("Umstellen für grenzen: stimmen bei Render und auf Staging alle Werte, läuft aber nur eine der zwei Instanzen, wird ohne weitere Änderung ausgeliefert", async (t) => {
  const render = await starteRender(t, { start: GRENZEN, laeuft: { ...GRENZEN, instanzen: 1 }, zeiten: WIE_BEI_RENDER });
  const lauf = await stelleHer(render, ZU_GRENZEN.auftrag);
  pruefeGruen(lauf);
  assert.deepEqual(render.aenderungen(), []);
  assert.deepEqual(auftraegeAn(render), NUR_STAGING);
  pruefeZeit(lauf.endeUm - auftragUm(render), WIE_BEI_RENDER.bauMs + WIE_BEI_RENDER.nacheinanderMs, "fertig nach dem Auftrag");
});

for (const [name, einmal] of [
  ["gibt Render die laufenden Instanzen nur einmal nicht lesbar heraus", [HTTP_SERVERFEHLER, {}]],
  ["nennt Render nur einmal eine Instanz zu wenig", [HTTP_OK, [{ id: "inst-erfunden", status: "RUNNING" }]]],
]) {
  test(`Umstellen für grenzen: stimmt alles und ${name}, zählt der Befehl noch einmal und liefert nicht aus`, async (t) => {
    let gezaehlt = 0;
    const stoerung = (anfrage) => {
      if (!anfrage.endsWith("/instances")) return undefined;
      gezaehlt += 1;
      return gezaehlt === 1 ? einmal : undefined;
    };
    const render = await starteRender(t, { start: GRENZEN, stoerung });
    pruefeGruen(await stelleHer(render, ZU_GRENZEN.auftrag));
    assert.deepEqual(render.auftraege(), []);
    assert.deepEqual(render.aenderungen(), []);
    assert.ok(gezaehlt > 1, `die laufenden Instanzen werden noch einmal gezählt, war: ${gezaehlt} Abfragen`);
  });
}

for (const [name, sichtbarNachMs] of [["sofort", 0], ["erst nach einer Minute", MINUTE_MS]]) {
  test(`Umstellen: nennt Render beim Ausliefern keine Kennung (HTTP 202) und zeigt den Deploy ${name} in der Liste, wartet der Befehl auf ihn und nicht auf den alten mit demselben Commit`, async (t) => {
    const start = { ...LAST, werte: { ...LAST.werte, LLM_MODEL: "erfundenes-modell" } };
    const render = await starteRender(t, { start, zeiten: WIE_BEI_RENDER, deploy: { ohneKennung: true, sichtbarNachMs } });
    const lauf = await stelleHer(render, ZU_LAST.auftrag);
    pruefeGruen(lauf);
    assert.deepEqual(auftraegeAn(render), NUR_STAGING);
    assert.ok(lauf.endeUm - auftragUm(render) >= WIE_BEI_RENDER.bauMs);
  });
}

test("Umstellen: endet der Deploy ohne Kennung (HTTP 202) rot, endet der Befehl sofort rot", async (t) => {
  const render = await starteRender(t, { zeiten: WIE_BEI_RENDER, deploy: { ohneKennung: true, endet: "build_failed" } });
  const lauf = await stelleHer(render, ZU_LAST.auftrag);
  pruefeRot(lauf, /hermes-staging/);
  pruefeZeit(lauf.endeUm - auftragUm(render), WIE_BEI_RENDER.bauMs, "rot nach dem Auftrag");
});

const SCHRITT_AUSLIEFERN = [/hermes-staging/, /ausliefer|deploy/i];

async function liefertBeimZweitenAufrufAus(render, verlangt) {
  const vorher = render.auftraege().length;
  const aenderungen = render.aenderungen().length;
  pruefeGruen(await stelleHer(render, verlangt));
  assert.equal(render.auftraege().length, vorher + 1, "der zweite Aufruf liefert erneut aus");
  assert.equal(render.aenderungen().length, aenderungen, "bei Render stimmt schon alles");
}

for (const [modus, { auftrag: verlangt, start }] of BEIDE_MODI) {
  for (const [name, antwort, imText] of [
    ["mit HTTP 401", [HTTP_NICHT_ANGEMELDET, {}], /HTTP 401/],
    ["mit HTTP 500", [HTTP_SERVERFEHLER, {}], /HTTP 500/],
    ["ohne Antwort", KEINE_ANTWORT, /keine Antwort/],
  ]) {
    test(`${modus}: nimmt Render das Ausliefern nicht an (${name}), endet der Befehl sofort rot, und ein zweiter Aufruf liefert erneut aus`, async (t) => {
      const stoerung = (anfrage, { auftraege }) => (anfrage.endsWith("/deploys") && anfrage.startsWith("POST ") && auftraege.length === 1 ? antwort : undefined);
      const render = await starteRender(t, { start, stoerung });
      const lauf = await stelleHer(render, verlangt);
      pruefeRot(lauf, ...SCHRITT_AUSLIEFERN, imText);
      assert.equal(render.auftraege().length, 1);
      assert.equal(lauf.endeUm, auftragUm(render), "der Befehl wartet nicht auf einen Deploy, den es nicht gibt");
      await liefertBeimZweitenAufrufAus(render, verlangt);
    });
  }

  for (const zustand of ["build_failed", "update_failed", "pre_deploy_failed", "canceled"]) {
    test(`${modus}: endet der Deploy mit ${zustand}, endet der Befehl sofort rot, und ein zweiter Aufruf liefert erneut aus`, async (t) => {
      const render = await starteRender(t, { start, zeiten: WIE_BEI_RENDER, deploy: { endet: (nummer) => (nummer === 1 ? zustand : "live") } });
      const lauf = await stelleHer(render, verlangt);
      pruefeRot(lauf, ...SCHRITT_AUSLIEFERN);
      pruefeZeit(lauf.endeUm - auftragUm(render), WIE_BEI_RENDER.bauMs, "rot nach dem Auftrag");
      await liefertBeimZweitenAufrufAus(render, verlangt);
    });
  }
}

const alteWerteBleiben = (alt) => ({ stand }) => statusAntwort({ ...stand, grenzen: { ...stand.grenzen, MAX_CALLS_PER_HOUR: Number(alt.werte.MAX_CALLS_PER_HOUR) } });

const nurErsterMinutenwert = ({ stand }) => statusAntwort({ ...stand, grenzen: { ...stand.grenzen, MINUTEN_STARTER: [20] } });

for (const [name, { auftrag: verlangt, start }, lage] of [
  ["wird der Deploy des Lastmodus nicht fertig", ZU_LAST, { zeiten: { bauMs: NIE } }],
  ["wird der Deploy des Normalmodus nicht fertig", ZU_NORMAL, { zeiten: { bauMs: NIE } }],
  ["meldet Staging nach dem Deploy nicht die Werte des Lastmodus", ZU_LAST, { status: alteWerteBleiben(NORMAL) }],
  ["meldet Staging nach dem Deploy nicht die Werte des Normalmodus", ZU_NORMAL, { status: alteWerteBleiben(LAST) }],
  ["meldet Staging nach dem Deploy des Normalmodus nur die Minuten des verkauften Preises", ZU_NORMAL, { status: nurErsterMinutenwert }],
  ["startet die zweite Instanz für grenzen nicht", ZU_GRENZEN, { zeiten: { nacheinanderMs: NIE } }],
]) {
  test(`Umstellen: ${name}, endet der Befehl nach 20 Minuten rot und nennt den Schritt, aber keinen Wert, und ein zweiter Aufruf liefert erneut aus`, async (t) => {
    const render = await starteRender(t, { start, ...lage });
    const lauf = await stelleHer(render, verlangt);
    pruefeRot(lauf, ...SCHRITT_AUSLIEFERN);
    assert.deepEqual(auftraegeAn(render), NUR_STAGING);
    pruefeZeit(lauf.endeUm - auftragUm(render), FRIST_MS, "rot nach dem Auftrag");
    pruefeRot(await stelleHer(render, verlangt), ...SCHRITT_AUSLIEFERN);
    assert.deepEqual(auftraegeAn(render), [auftrag(STAGING), auftrag(STAGING)], "der zweite Aufruf liefert erneut aus");
  });
}

test("Umstellen für grenzen: fehlte nach 20 Minuten die zweite Instanz, liefert ein zweiter Aufruf erneut aus und endet grün, sobald zwei neue laufen", async (t) => {
  const nacheinanderMs = (nummer) => (nummer === 1 ? NIE : WIE_BEI_RENDER.nacheinanderMs);
  const render = await starteRender(t, { start: LAST, zeiten: { ...WIE_BEI_RENDER, nacheinanderMs } });
  pruefeRot(await stelleHer(render, ZU_GRENZEN.auftrag), ...SCHRITT_AUSLIEFERN);
  await liefertBeimZweitenAufrufAus(render, ZU_GRENZEN.auftrag);
  pruefeZeit(render.uhr.jetzt() - render.auftraege()[1].um, WIE_BEI_RENDER.bauMs + WIE_BEI_RENDER.nacheinanderMs, "fertig nach dem zweiten Auftrag");
});

const ERSATZ_ALT = Object.freeze({ commit: ALTER_COMMIT });

test("Lastmodus: läuft der Ersatz-Server mit einem anderen Commit, wird er zuerst ausgeliefert, und erst wenn er den Commit des Laufs nennt, ändert sich etwas an Staging", async (t) => {
  for (const { auftrag: verlangt, start, ziel } of [ZU_LAST, ZU_GRENZEN]) {
    const render = await starteRender(t, { start, zeiten: WIE_BEI_RENDER, ersatz: ERSATZ_ALT });
    pruefeGruen(await stelleHer(render, verlangt));
    assert.deepEqual(auftraegeAn(render), [auftrag(ERSATZ_SERVER), auftrag(STAGING)]);
    assert.ok(render.ersteAenderungUm() >= auftragUm(render) + WIE_BEI_RENDER.bauMs, "Staging spricht den Ersatz-Server beim Start an");
    assert.deepEqual(render.stand(), ziel);
  }
});

test("Lastmodus: stimmt bei Render alles, meldet Staging aber alte Werte, wird auch dann zuerst der Ersatz-Server ausgeliefert", async (t) => {
  const render = await starteRender(t, { start: LAST, laeuft: NORMAL, zeiten: WIE_BEI_RENDER, ersatz: ERSATZ_ALT });
  pruefeGruen(await stelleHer(render, ZU_LAST.auftrag));
  assert.deepEqual(auftraegeAn(render), [auftrag(ERSATZ_SERVER), auftrag(STAGING)]);
  assert.ok(render.auftraege()[1].um >= auftragUm(render) + WIE_BEI_RENDER.bauMs);
});

for (const [name, lage, auftraege] of [
  ["ist nicht erreichbar", { ersatz: { weg: true } }, []],
  ["meldet 20 Minuten lang weiter den alten Commit", { ersatz: { ...ERSATZ_ALT, deploy: { bauMs: NIE } } }, [auftrag(ERSATZ_SERVER)]],
  ["lässt sich bei Render nicht ausliefern", { ersatz: ERSATZ_ALT, stoerung: (anfrage) => (anfrage.startsWith("POST ") ? [HTTP_SERVERFEHLER, {}] : undefined) }, [auftrag(ERSATZ_SERVER)]],
]) {
  test(`Lastmodus: der Ersatz-Server ${name}, dann endet der Befehl rot, und Staging bleibt, wie es war`, async (t) => {
    const render = await starteRender(t, lage);
    pruefeRot(await stelleHer(render, ZU_LAST.auftrag), /ersatz/i);
    assert.deepEqual(render.aenderungen(), []);
    assert.deepEqual(auftraegeAn(render), auftraege);
    assert.deepEqual(render.stand(), NORMAL);
  });
}

test("Normalmodus: ein ausgefallener Ersatz-Server hält das Zurückstellen nicht auf", async (t) => {
  const render = await starteRender(t, { start: LAST, ersatz: { weg: true } });
  pruefeGruen(await stelleHer(render, ZU_NORMAL.auftrag));
  assert.deepEqual(auftraegeAn(render), NUR_STAGING);
  assert.deepEqual(render.stand(), NORMAL);
});

const ohne = (zugaenge, fehlend) => Object.fromEntries(Object.entries(zugaenge).filter(([name]) => !fehlend.includes(name)));

for (const [modus, { auftrag: verlangt, start }] of BEIDE_MODI) {
  const zugaenge = zugaengeFuer(verlangt.modus);
  test(`${modus}: fehlen Zugänge, endet der Befehl vor der ersten Anfrage und nennt genau die fehlenden Namen`, async (t) => {
    const namen = Object.keys(zugaenge);
    for (const fehlend of [...namen.map((name) => [name]), namen]) {
      const render = await starteRender(t, { start });
      const lauf = await stelleHer(render, { ...verlangt, zugaenge: ohne(zugaenge, fehlend) });
      pruefeRot(lauf);
      assert.deepEqual(namen.filter((name) => new RegExp(`\\b${name}\\b`).test(lauf.fehler.message)), fehlend);
      assert.deepEqual(render.anfragen, []);
      assert.deepEqual(render.abgefragt, []);
    }
  });
}

test("Modus-Befehl: nimmt Render das Ausliefern nicht an, endet er rot mit einer Zeile, die Schritt und Status nennt", async (t) => {
  const render = await starteRender(t, { start: LAST, stoerung: (anfrage) => (/^POST .*\/deploys$/.test(anfrage) ? [HTTP_SERVERFEHLER, {}] : undefined) });
  const { code, stdout, stderr } = await rufeAuf(render, ["normal"]);
  assert.match(stderr, /^Staging-Lastlauf abgebrochen: [^\n]*hermes-staging[^\n]*HTTP 500[^\n]*\n$/);
  assert.equal(code, 1);
  pruefeOhneWerte(stdout + stderr);
});
