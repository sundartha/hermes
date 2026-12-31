import { test } from "node:test";
import assert from "node:assert/strict";
import { FAKE_FIRST_CHUNK, FAKE_REST_CHUNK } from ".././helpers/fake-tts-stream.mjs";
import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";

const { createTtsStore } = await ladeSprachdienste();

const ZEITGRENZE_MS = 120_000;
const TTL_MS = 60000;
const SHORT_TTL_MS = 5;
const TTL_WAIT_MS = 30;
const BYTES_A = Buffer.from(FAKE_FIRST_CHUNK);
const BYTES_B = Buffer.from(FAKE_REST_CHUNK);

function fertigesAudio(bytes, contentType = "audio/mpeg") {
  return { bytes: Promise.resolve(bytes), contentType };
}

test("put -> takeOnce liefert exakt die Bytes + ContentType", async () => {
  const store = createTtsStore({ ttlMs: TTL_MS });
  const bytes = BYTES_A;
  const token = store.put(fertigesAudio(bytes));
  const result = await store.takeOnce(token);
  assert.deepEqual(result, { bytes, contentType: "audio/mpeg" });
});

test("Zweiter takeOnce fuer denselben Token -> null (EINMALIGER Abruf)", async () => {
  const store = createTtsStore({ ttlMs: TTL_MS });
  const token = store.put(fertigesAudio(BYTES_A));
  assert.notEqual(await store.takeOnce(token), null);
  assert.equal(await store.takeOnce(token), null);
});

test("Unbekannter Token -> null", async () => {
  const store = createTtsStore({ ttlMs: TTL_MS });
  assert.equal(await store.takeOnce("nie-vergeben"), null);
});

test("Nach Ablauf der TTL -> null (kein Nichtabruf-Leck)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = createTtsStore({ ttlMs: SHORT_TTL_MS });
  const token = store.put(fertigesAudio(BYTES_A));
  t.mock.timers.tick(TTL_WAIT_MS);
  assert.equal(await store.takeOnce(token), null);
});

test("Zwei put() -> verschiedene, URL-sichere Tokens (base64url, kein Escaping noetig)", () => {
  const store = createTtsStore({ ttlMs: TTL_MS });
  const t1 = store.put(fertigesAudio(BYTES_A));
  const t2 = store.put(fertigesAudio(BYTES_B));
  assert.notEqual(t1, t2);
  assert.match(t1, /^[A-Za-z0-9_-]+$/, "base64url-Alphabet, kein +/=");
  assert.match(t2, /^[A-Za-z0-9_-]+$/, "base64url-Alphabet, kein +/=");
});

test("IE7: ein noch laufendes Versprechen wird beim Abruf abgewartet", async () => {
  const store = createTtsStore({ ttlMs: TTL_MS });
  const bytes = BYTES_B;
  let liefern;
  const token = store.put({
    contentType: "audio/mpeg",
    bytes: new Promise((resolve) => {
      liefern = resolve;
    }),
  });
  const abruf = store.takeOnce(token);
  liefern(bytes);
  assert.deepEqual(await abruf, { bytes, contentType: "audio/mpeg" });
});

test("IE7: takeOnce loescht VOR dem Warten -> paralleler zweiter Abruf bekommt null", async () => {
  const store = createTtsStore({ ttlMs: TTL_MS });
  let liefern;
  const token = store.put({
    contentType: "audio/mpeg",
    bytes: new Promise((resolve) => {
      liefern = resolve;
    }),
  });
  const ersterAbruf = store.takeOnce(token);
  const zweiterAbruf = store.takeOnce(token);
  assert.equal(await zweiterAbruf, null, "kein zweiter Konsument derselben Ausgabe");
  liefern(BYTES_A);
  assert.notEqual(await ersterAbruf, null);
});

test("3365-K12: gehaltene Datei ist mehrfach abrufbar, nach release null, ohne Option bleibt es ein Einmalabruf", async () => {
  const store = createTtsStore({ ttlMs: TTL_MS });
  const gehalten = store.put(fertigesAudio(BYTES_A), { bisFreigabe: true });
  const erwartet = { bytes: BYTES_A, contentType: "audio/mpeg" };
  assert.deepEqual(await store.takeOnce(gehalten), erwartet);
  assert.deepEqual(await store.takeOnce(gehalten), erwartet);
  store.release(gehalten);
  assert.equal(await store.takeOnce(gehalten), null);
  const einmal = store.put(fertigesAudio(BYTES_A));
  assert.deepEqual(await store.takeOnce(einmal), erwartet);
  assert.equal(await store.takeOnce(einmal), null);
  assert.doesNotThrow(() => store.release("unbekannt"));
});

test("3365-K12: eigene Lebensdauer einer gehaltenen Datei ersetzt die Standard-Lebensdauer in beide Richtungen", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = createTtsStore({ ttlMs: TTL_MS });
  const kurz = store.put(fertigesAudio(BYTES_A), { bisFreigabe: true, ttlMs: SHORT_TTL_MS });
  const langStore = createTtsStore({ ttlMs: SHORT_TTL_MS });
  const gehalten = langStore.put(fertigesAudio(BYTES_A), { bisFreigabe: true, ttlMs: TTL_MS });
  t.mock.timers.tick(TTL_WAIT_MS);
  assert.equal(await store.takeOnce(kurz), null);
  assert.notEqual(await langStore.takeOnce(gehalten), null);
});

const AUDIO = Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x01]);
const TYP = "audio/mpeg";

function fertigesAudioMitTyp(bytes = AUDIO) {
  return { bytes: Promise.resolve(bytes), contentType: TYP };
}

function gemeinsameEinmalAblage() {
  const zeilen = new Map();
  return {
    ablegen: async (token, audio) => {
      const bytes = await audio.bytes;
      await new Promise((weiter) => setImmediate(weiter));
      zeilen.set(token, { bytes, contentType: audio.contentType });
    },
    holen: async (token) => {
      const zeile = zeilen.get(token) ?? null;
      zeilen.delete(token);
      return zeile;
    },
  };
}

function zweiInstanzenMitEinmalAblage() {
  const ablage = gemeinsameEinmalAblage();
  return [createTtsStore({ ttlMs: TTL_MS, ablage }), createTtsStore({ ttlMs: TTL_MS, ablage })];
}

test("Legt eine Instanz den Ton in die gemeinsame Ablage, liefert ihn die andere, sobald es das Token gibt", async () => {
  const [ablegende, andere] = zweiInstanzenMitEinmalAblage();
  const token = await ablegende.put(fertigesAudioMitTyp());
  assert.deepEqual(await andere.takeOnce(token), { bytes: AUDIO, contentType: TYP });
});

test("Hat die andere Instanz den Ton schon ausgeliefert, liefert ihn die ablegende nicht noch einmal", async () => {
  const [ablegende, andere] = zweiInstanzenMitEinmalAblage();
  const token = await ablegende.put(fertigesAudioMitTyp());
  await andere.takeOnce(token);
  assert.equal(await ablegende.takeOnce(token), null);
});

test("Ablage aktiv: scheitert die Ablage, scheitert put und es gibt keinen Token", async () => {
  const ablage = {
    ...gemeinsameEinmalAblage(),
    ablegen: async () => {
      throw new Error("db weg");
    },
  };
  await assert.rejects(() => createTtsStore({ ttlMs: TTL_MS, ablage }).put(fertigesAudioMitTyp()), /db weg/);
});

test("Ein Vorspann bis zur Freigabe bleibt trotz Einmal-Ablage in seiner Instanz und ist dort bis zur Freigabe mehrfach abrufbar", async () => {
  const [ablegende, andere] = zweiInstanzenMitEinmalAblage();
  const token = await ablegende.put(fertigesAudioMitTyp(), { bisFreigabe: true });
  assert.equal(await andere.takeOnce(token), null);
  assert.deepEqual(await ablegende.takeOnce(token), { bytes: AUDIO, contentType: TYP });
  assert.deepEqual(await ablegende.takeOnce(token), { bytes: AUDIO, contentType: TYP });
  ablegende.release(token);
  assert.equal(await ablegende.takeOnce(token), null);
});

const GELIEFERT = { bytes: AUDIO, contentType: TYP };

function aufzeichnendeAblage({ gelesen = null } = {}) {
  const aufrufe = { lesen: [], holen: [] };
  const bisFreigabe = {
    ablegen: async () => {},
    lesen: async (token) => {
      aufrufe.lesen.push(token);
      return gelesen;
    },
    freigeben: async () => {},
  };
  const normal = {
    ablegen: async () => {},
    holen: async (token) => {
      aufrufe.holen.push(token);
      return null;
    },
  };
  return { aufrufe, bisFreigabe, normal };
}

test("takeOnce faellt ohne Eintrag auf die Ablage bis Freigabe zurueck, nachdem die einmalige Ablage nichts hat", async () => {
  const { aufrufe, bisFreigabe, normal } = aufzeichnendeAblage({ gelesen: GELIEFERT });
  const store = createTtsStore({ ttlMs: TTL_MS, ablage: normal, bisFreigabeAblage: bisFreigabe });
  assert.deepEqual(await store.takeOnce("tok"), GELIEFERT);
  assert.deepEqual(aufrufe.holen, ["tok"]);
  assert.deepEqual(aufrufe.lesen, ["tok"]);
});

test("takeOnce liest nicht aus der Ablage bis Freigabe, wenn die einmalige Ablage das Audio hat", async () => {
  const { aufrufe, bisFreigabe } = aufzeichnendeAblage({ gelesen: GELIEFERT });
  const normal = { ablegen: async () => {}, holen: async () => ({ bytes: AUDIO, contentType: "audio/wav" }) };
  const store = createTtsStore({ ttlMs: TTL_MS, ablage: normal, bisFreigabeAblage: bisFreigabe });
  assert.deepEqual(await store.takeOnce("tok"), { bytes: AUDIO, contentType: "audio/wav" });
  assert.deepEqual(aufrufe.lesen, []);
});

test("takeOnce liest ohne einmalige Ablage nur aus der Ablage bis Freigabe und ohne beide liefert es nichts", async () => {
  const { bisFreigabe } = aufzeichnendeAblage({ gelesen: GELIEFERT });
  assert.deepEqual(await createTtsStore({ ttlMs: TTL_MS, bisFreigabeAblage: bisFreigabe }).takeOnce("tok"), GELIEFERT);
  assert.equal(await createTtsStore({ ttlMs: TTL_MS }).takeOnce("tok"), null);
});

function geteilteAblage({ uhr = { ms: 0 } } = {}) {
  const zeilen = new Map();
  return {
    ablegen: async (token, audio, { ttlMs }) => {
      zeilen.set(token, { bytes: await audio.bytes, contentType: audio.contentType, ablaufMs: uhr.ms + ttlMs });
    },
    lesen: async (token) => {
      const { ablaufMs = 0, ...ton } = zeilen.get(token) ?? {};
      return uhr.ms < ablaufMs ? ton : null;
    },
    freigeben: async (token) => {
      zeilen.delete(token);
    },
  };
}

const ablageAudio = () => ({ bytes: new Uint8Array([1, 2, 3]), contentType: "audio/mpeg" });

test("nach erfolgreichem Ablegen liefert takeOnce nach release auf einer zweiten Store-Instanz mit derselben Ablage nichts mehr", async () => {
  const bisFreigabeAblage = geteilteAblage();
  const a = createTtsStore({ ttlMs: 60000, bisFreigabeAblage });
  const b = createTtsStore({ ttlMs: 60000, bisFreigabeAblage });
  const token = await a.put(ablageAudio(), { bisFreigabe: true });
  assert.deepEqual((await b.takeOnce(token)).bytes, new Uint8Array([1, 2, 3]));
  b.release(token);
  await new Promise((weiter) => setImmediate(weiter));
  assert.equal(await a.takeOnce(token), null);
});

test("Hat ein Ton eine eigene Frist von 7 Sekunden, liefert ihn die zweite Instanz kurz davor noch und danach nicht mehr", async () => {
  const uhr = { ms: 0 };
  const bisFreigabeAblage = geteilteAblage({ uhr });
  const ablegende = createTtsStore({ ttlMs: 60_000, bisFreigabeAblage });
  const andere = createTtsStore({ ttlMs: 60_000, bisFreigabeAblage });
  const token = await ablegende.put(fertigesAudioMitTyp(), { bisFreigabe: true, ttlMs: 7_000 });
  uhr.ms = 6_999;
  assert.deepEqual(await andere.takeOnce(token), GELIEFERT);
  uhr.ms = 7_000;
  assert.equal(await andere.takeOnce(token), null);
});

test("Ein Ton für den einmaligen Abruf landet nicht in der Ablage bis zur Freigabe, eine andere Instanz bekommt ihn nicht", async () => {
  const bisFreigabeAblage = geteilteAblage();
  const token = await createTtsStore({ ttlMs: TTL_MS, bisFreigabeAblage }).put(fertigesAudioMitTyp());
  assert.equal(await createTtsStore({ ttlMs: TTL_MS, bisFreigabeAblage }).takeOnce(token), null);
});

function ausgefalleneAblage() {
  const freigabeGescheitert = Promise.withResolvers();
  return {
    freigabeGescheitert: freigabeGescheitert.promise,
    ablegen: async () => {
      throw new Error("db weg");
    },
    lesen: async () => null,
    freigeben: async () => {
      freigabeGescheitert.resolve();
      throw new Error("db weg");
    },
  };
}

test("Scheitert die Ablage bis zur Freigabe, liefert das Token den Ton trotzdem", async (t) => {
  t.mock.method(console, "error", () => {});
  const store = createTtsStore({ ttlMs: TTL_MS, bisFreigabeAblage: ausgefalleneAblage() });
  const token = await store.put(fertigesAudioMitTyp(), { bisFreigabe: true });
  assert.deepEqual(await store.takeOnce(token), GELIEFERT);
});

test("Scheitert das Freigeben in der Ablage, wirft es nicht, und die Instanz liefert den Ton nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  const bisFreigabeAblage = ausgefalleneAblage();
  const store = createTtsStore({ ttlMs: TTL_MS, bisFreigabeAblage });
  const token = await store.put(fertigesAudioMitTyp(), { bisFreigabe: true });
  assert.doesNotThrow(() => store.release(token));
  await bisFreigabeAblage.freigabeGescheitert;
  assert.equal(await store.takeOnce(token), null);
});
