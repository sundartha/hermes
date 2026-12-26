import { test } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from ".././pglite-helfer.js";
import { makePgStore } from "../../src/store/pg.js";
import { makeAccounts } from "../../src/kundenkonto/web-auth.js";
import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { checkSubAlreadyMerged } from "../../src/kundenkonto/onboard-guard.js";

const runnerFor = (db) => ({
  withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
});

const SHARED_EMAIL = "shared@x";
const SUB_1 = "u1";
const SUB_2 = "u2";
const TENANT_1 = tenantIdForSubject(SUB_1);

test("tenant-prolif-b: nach einem Neustart loest der gemergte sub2 ueber die Datenbank kanonisch auf", async () => {
  const db = await neuePglite();
  const boot = makePgStore(runnerFor(db));
  await boot.init();
  const accounts = makeAccounts(runnerFor(db));
  await accounts.upsertOnFirstLogin({ sub: SUB_1, email: SHARED_EMAIL });
  await accounts.upsertOnFirstLogin({ sub: SUB_2, email: SHARED_EMAIL });
  const reborn = makePgStore(runnerFor(db));
  await reborn.init();
  assert.equal(await reborn.mandantZuAnmeldung(SUB_1), TENANT_1);
  assert.equal(await reborn.mandantZuAnmeldung(SUB_2), TENANT_1, "gemergter Zweit-sub loest auf den kanonischen Tenant");
  assert.equal(
    await reborn.mandantZuAnmeldung(SUB_1),
    await reborn.mandantZuAnmeldung(SUB_2),
    "beide subs -> derselbe Tenant",
  );
});

test("tenant-prolif-b: ein Login nach dem Start ist ohne Neustart und ohne Bindung im Speicher aufloesbar (kein Race)", async () => {
  const db = await neuePglite();
  const store = makePgStore(runnerFor(db));
  await store.init();
  const accounts = makeAccounts(runnerFor(db));
  await accounts.upsertOnFirstLogin({ sub: SUB_1, email: SHARED_EMAIL });
  await accounts.upsertOnFirstLogin({ sub: SUB_2, email: SHARED_EMAIL });
  assert.equal(await store.mandantZuAnmeldung(SUB_2), TENANT_1, "gemergter sub sofort aufloesbar (ohne reinit)");
  assert.equal(await store.mandantZuAnmeldung(SUB_1), TENANT_1, "Primaer-sub sofort aufloesbar (ohne reinit)");
});

test("tenant-prolif-b: Onboard-Guard-Bedingung - mandantZuAnmeldung(gemergt) != tenantIdForSubject", async () => {
  const db = await neuePglite();
  const boot = makePgStore(runnerFor(db));
  await boot.init();
  const accounts = makeAccounts(runnerFor(db));
  await accounts.upsertOnFirstLogin({ sub: SUB_1, email: SHARED_EMAIL });
  await accounts.upsertOnFirstLogin({ sub: SUB_2, email: SHARED_EMAIL });
  const reborn = makePgStore(runnerFor(db));
  await reborn.init();
  const canonical = await reborn.mandantZuAnmeldung(SUB_2);
  assert.equal(canonical, TENANT_1);
  assert.notEqual(
    canonical,
    tenantIdForSubject(SUB_2),
    "u2 wuerde sonst t_u2 als Zweit-Tenant erzeugen",
  );
});

test("checkSubAlreadyMerged: gemergter Zweit-sub -> 409 + Kennung sub_already_merged (blockt den Zweit-Tenant-Kauf)", async () => {
  const db = await neuePglite();
  const boot = makePgStore(runnerFor(db));
  await boot.init();
  const accounts = makeAccounts(runnerFor(db));
  await accounts.upsertOnFirstLogin({ sub: SUB_1, email: SHARED_EMAIL });
  await accounts.upsertOnFirstLogin({ sub: SUB_2, email: SHARED_EMAIL });
  const reborn = makePgStore(runnerFor(db));
  await reborn.init();
  const result = await checkSubAlreadyMerged({
    sub: SUB_2,
    tenantId: tenantIdForSubject(SUB_2),
    mandantZuAnmeldung: reborn.mandantZuAnmeldung,
  });
  assert.deepEqual(result, { status: 409, error: "sub_already_merged" }, "Kennung statt Satz");
});

test("checkSubAlreadyMerged: Primaer-sub (canonical === tenantId) -> null (kein falscher 409)", async () => {
  const db = await neuePglite();
  const boot = makePgStore(runnerFor(db));
  await boot.init();
  const accounts = makeAccounts(runnerFor(db));
  await accounts.upsertOnFirstLogin({ sub: SUB_1, email: SHARED_EMAIL });
  const reborn = makePgStore(runnerFor(db));
  await reborn.init();
  const result = await checkSubAlreadyMerged({
    sub: SUB_1,
    tenantId: tenantIdForSubject(SUB_1),
    mandantZuAnmeldung: reborn.mandantZuAnmeldung,
  });
  assert.equal(result, null);
});

test("checkSubAlreadyMerged: isoliert ohne Store - unbekannter sub -> null, sub-los (Operator-Pfad) -> null", async () => {
  const noMatch = await checkSubAlreadyMerged({
    sub: "unbekannt",
    tenantId: "t_unbekannt",
    mandantZuAnmeldung: async () => null,
  });
  assert.equal(noMatch, null, "mandantZuAnmeldung liefert null -> kein Treffer, kein 409");

  const noSub = await checkSubAlreadyMerged({
    sub: null,
    tenantId: "t_operator",
    mandantZuAnmeldung: async () => {
      throw new Error("mandantZuAnmeldung darf ohne sub nie aufgerufen werden");
    },
  });
  assert.equal(noSub, null, "Operator-Pfad ohne idpSubject bleibt byte-identisch (kein Guard)");
});

import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { BOOTSTRAP_TENANT_ID, makePgTestStore } from ".././pg-helpers.js";
import { operatorAuthPassThrough, startRouterApp } from ".././operator-route-app.js";
import { withConfigNamespaces } from ".././config-namespaces-helper.js";
import { postJson } from ".././anrufe/routen-server.js";

const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const SUB_GEMERGT_KENNUNG = "sub_already_merged";
const TENANT_2 = tenantIdForSubject(SUB_2);

function onboardKonfiguration({ maxNumbersPerTenant = 1 } = {}) {
  return withConfigNamespaces({
    maxNumbers: 5,
    maxNumbersPerTenant,
    provisioningEnabled: true,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    defaultTenantBudgetCents: 0,
  });
}

function anbieterMitRetryErgebnis(retryErgebnis) {
  const aufrufe = { queueProvisioning: [], triggerTenantProvisioning: [] };
  return {
    aufrufe,
    queueProvisioning: async (numberId, tenantId) => {
      aufrufe.queueProvisioning.push({ numberId, tenantId });
      return { ok: true, jobId: "job_prolif" };
    },
    runProvisioningDrainExclusive: async () => {},
    triggerTenantProvisioning: async (tenantId) => {
      aufrufe.triggerTenantProvisioning.push(tenantId);
      return retryErgebnis;
    },
  };
}

async function onboardingStarten({ store, konfiguration = onboardKonfiguration(), retryErgebnis = null }) {
  const protokoll = [];
  const provisioning = anbieterMitRetryErgebnis(retryErgebnis);
  const router = makeOnboardRoutes({
    store,
    config: konfiguration,
    audit: (aktion, _req, detail) => protokoll.push([aktion, detail]),
    provisioning,
    operatorAuth: operatorAuthPassThrough(),
  });
  const app = await startRouterApp(router);
  const senden = async (pfad, body) => {
    const res = await postJson(`${app.base}${pfad}`, body);
    return { status: res.status, body: await res.json() };
  };
  return { senden, protokoll, provisioning, close: app.close };
}

async function storeMitGemergtemZweitSub() {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB_1, email: SHARED_EMAIL });
  await accounts.upsertOnFirstLogin({ sub: SUB_2, email: SHARED_EMAIL });
  await store.init();
  return { store, runner };
}

async function frischGeladen(store, runner) {
  await store.schreibvorgaengeAbwarten();
  const zweite = makePgStore(runner);
  await zweite.init();
  return bestandVon(zweite);
}

async function bestandVon(store) {
  return { tenants: await store.mandantenSperren(), numbers: await store.alleNummern() };
}

test("[NIE1] Onboarding mit gemergtem Zweit-sub -> 409 mit der Kennung sub_already_merged, kein Tenant, keine Nummer, kein Nummernkauf", async () => {
  const { store, runner } = await storeMitGemergtemZweitSub();
  const nummernVorher = (await store.alleNummern()).length;
  const onboarding = await onboardingStarten({ store });
  try {
    const antwort = await onboarding.senden("/api/onboard", { idpSubject: SUB_2 });
    assert.deepEqual(antwort, { status: HTTP_CONFLICT, body: { error: SUB_GEMERGT_KENNUNG } }, "Kennung statt Satz");
    assert.equal(await store.ensureTenant(TENANT_2), false, "kein Zweit-Tenant angelegt");
    assert.equal((await store.alleNummern()).length, nummernVorher, "keine Nummer angefragt");
    assert.deepEqual(onboarding.provisioning.aufrufe.queueProvisioning, [], "kein Nummernkauf angestossen");
    const geladen = await frischGeladen(store, runner);
    assert.equal(geladen.tenants.some((t) => t.id === TENANT_2), false, "kein Zweit-Tenant nach Neuladen");
    assert.equal(geladen.numbers.length, nummernVorher, "keine Nummer nach Neuladen");
  } finally {
    await onboarding.close();
  }
});

test("tenant-prolif-b: abgewiesener gemergter Zweit-sub wird als onboard_denied mit Grund sub_already_merged protokolliert", async () => {
  const { store } = await storeMitGemergtemZweitSub();
  const onboarding = await onboardingStarten({ store });
  try {
    await onboarding.senden("/api/onboard", { idpSubject: SUB_2 });
    assert.deepEqual(onboarding.protokoll, [
      ["onboard_denied", `tenant=${TENANT_2} grund=sub_already_merged`],
    ]);
  } finally {
    await onboarding.close();
  }
});

test("tenant-prolif-b: Nummer-Anfrage ueber der Tenant-Grenze -> 409, Protokoll mit Grund, keine Nummer und kein Nummernkauf", async () => {
  const { store, runner } = await makePgTestStore();
  const onboarding = await onboardingStarten({
    store,
    konfiguration: onboardKonfiguration({ maxNumbersPerTenant: 0 }),
  });
  try {
    const antwort = await onboarding.senden("/api/onboard", { tenantId: "t_grenze" });
    assert.deepEqual(antwort, {
      status: HTTP_CONFLICT,
      body: { error: "tenant_cap" },
    }, "error ist der Grund der Ablehnung");
    assert.deepEqual(onboarding.protokoll, [["onboard_denied", "tenant=t_grenze grund=tenant_cap"]]);
    assert.deepEqual(onboarding.provisioning.aufrufe.queueProvisioning, [], "kein Nummernkauf angestossen");
    const { numbers } = await frischGeladen(store, runner);
    assert.equal(numbers.some(({ tenantId }) => tenantId === "t_grenze"), false, "keine Nummer nach Neuladen");
  } finally {
    await onboarding.close();
  }
});

test("tenant-prolif-b: Retry ohne aktiven, verifizierten Subscriber -> 403 und Protokoll onboard_retry_denied", async () => {
  const { store } = await makePgTestStore();
  const onboarding = await onboardingStarten({ store });
  try {
    const antwort = await onboarding.senden("/api/onboard/retry", { tenantId: "t_ohne_abo" });
    assert.deepEqual(antwort, {
      status: HTTP_FORBIDDEN,
      body: { error: "no_verified_subscriber" },
    }, "Kennung statt Satz");
    assert.deepEqual(onboarding.protokoll, [
      ["onboard_retry_denied", "tenant=t_ohne_abo grund=kein_aktiver_subscriber"],
    ]);
    assert.deepEqual(onboarding.provisioning.aufrufe.triggerTenantProvisioning, []);
  } finally {
    await onboarding.close();
  }
});

test("tenant-prolif-b: abgelehnter Retry ohne eigene Meldung -> 409 mit dem Grund als Kennung und Protokoll onboard_retry", async () => {
  const { store } = await makePgTestStore();
  await store.setKycLevel(BOOTSTRAP_TENANT_ID, KYC_OUTBOUND_MIN);
  const onboarding = await onboardingStarten({
    store,
    retryErgebnis: { ok: false, fehler: "already_provisioned" },
  });
  try {
    const antwort = await onboarding.senden("/api/onboard/retry", { tenantId: BOOTSTRAP_TENANT_ID });
    assert.deepEqual(antwort, {
      status: HTTP_CONFLICT,
      body: { error: "already_provisioned" },
    }, "error ist der Grund der Ablehnung");
    assert.deepEqual(onboarding.protokoll, [
      ["onboard_retry", `tenant=${BOOTSTRAP_TENANT_ID} ok=false grund=already_provisioned`],
    ]);
  } finally {
    await onboarding.close();
  }
});

function bestandAus(zustand) {
  return {
    tenants: zustand.tenants.map((t) => t.id).sort(),
    nummern: zustand.numbers.map((n) => n.id).sort(),
  };
}

test("[NIE1] vollstaendige, sonst gueltige Onboard-Anfrage eines gemergten Zweit-sub -> 409 mit der Kennung sub_already_merged, Tenants, Nummern und Nummernkauf bleiben unberuehrt", async () => {
  const { store, runner } = await storeMitGemergtemZweitSub();
  const bestandVorher = bestandAus(await bestandVon(store));
  const onboarding = await onboardingStarten({ store });
  try {
    const antwort = await onboarding.senden("/api/onboard", {
      idpSubject: SUB_2,
      firstName: "Zweit",
      lastName: "Konto",
      privateNumber: "+491701234567",
    });
    assert.equal(antwort.status, HTTP_CONFLICT);
    assert.deepEqual(antwort.body, { error: SUB_GEMERGT_KENNUNG }, "Kennung statt Satz");
    assert.deepEqual(
      bestandAus(await frischGeladen(store, runner)),
      bestandVorher,
      "Tenants und Nummern unveraendert",
    );
    assert.deepEqual(
      onboarding.provisioning.aufrufe,
      { queueProvisioning: [], triggerTenantProvisioning: [] },
      "kein Nummernkauf angestossen",
    );
  } finally {
    await onboarding.close();
  }
});

const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const KENNUNG = /^[a-z0-9_]+$/;

const ONBOARD_FEHLERTABELLE = [
  ["tenantId fehlt", { body: {} }, HTTP_BAD_REQUEST, "invalid_tenant_id"],
  ["tenantId mit Leerzeichen", { body: { tenantId: "t mit leer" } }, HTTP_BAD_REQUEST, "invalid_tenant_id"],
  ["tenantId leer", { body: { tenantId: "" } }, HTTP_BAD_REQUEST, "invalid_tenant_id"],
  ["tenantId als Zahl", { body: { tenantId: 42 } }, HTTP_BAD_REQUEST, "invalid_tenant_id"],
  ["idpSubject leer", { body: { tenantId: "t_tabelle", idpSubject: "" } }, HTTP_BAD_REQUEST, "invalid_idp_subject"],
  ["idpSubject als Zahl", { body: { tenantId: "t_tabelle", idpSubject: 42 } }, HTTP_BAD_REQUEST, "invalid_idp_subject"],
  [
    "privateNumber keine Nummer",
    { body: { tenantId: "t_tabelle_pn", privateNumber: "not-a-number" } },
    HTTP_BAD_REQUEST,
    "invalid_private_number",
  ],
  [
    "Mandantendecke erreicht",
    { body: { tenantId: "t_tabelle_decke" }, nummern: { maxNumbersPerTenant: 0 } },
    HTTP_CONFLICT,
    "tenant_cap",
  ],
  [
    "Plattformdecke erreicht",
    { body: { tenantId: "t_tabelle_voll" }, nummern: { maxNumbers: 0 } },
    HTTP_TOO_MANY_REQUESTS,
    "global_cap",
  ],
  [
    "Warteschlange nimmt den Kauf nicht auf",
    { body: { tenantId: "t_tabelle_schlange" }, warteschlangeKaputt: true },
    HTTP_SERVICE_UNAVAILABLE,
    "persistence_failed",
  ],
];

const WIEDERHOLUNG_FEHLERTABELLE = [
  ["already_provisioned", HTTP_CONFLICT, "already_provisioned"],
  ["tenant_cap", HTTP_CONFLICT, "tenant_cap"],
  ["global_cap", HTTP_TOO_MANY_REQUESTS, "global_cap"],
  ["persist_error", HTTP_SERVICE_UNAVAILABLE, "persist_error"],
  ["grund_den_niemand_kennt", HTTP_BAD_REQUEST, "grund_den_niemand_kennt"],
  ["Grund mit Leerzeichen", HTTP_BAD_REQUEST, "retry_rejected"],
];

async function onboardTabellenApp({ store, nummern = {}, warteschlangeKaputt = false, retryErgebnis = null }) {
  const provisioning = {
    queueProvisioning: async () =>
      warteschlangeKaputt ? { ok: false, fehler: "persist_error" } : { ok: true, wert: { jobId: "job_tabelle" } },
    runProvisioningDrainExclusive: async () => {},
    triggerTenantProvisioning: async () => retryErgebnis,
  };
  const konfiguration = withConfigNamespaces({
    maxNumbers: 5,
    maxNumbersPerTenant: 1,
    provisioningEnabled: true,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    defaultTenantBudgetCents: 0,
    ...nummern,
  });
  const router = makeOnboardRoutes({
    store,
    config: konfiguration,
    audit: () => {},
    provisioning,
    operatorAuth: operatorAuthPassThrough(),
  });
  const app = await startRouterApp(router);
  const senden = async (pfad, body) => {
    const res = await postJson(`${app.base}${pfad}`, body);
    return { status: res.status, body: await res.json() };
  };
  return { senden, close: app.close };
}

test("Fehlertabelle POST /api/onboard: je Fall Status wie heute und eine Kennung in error, eine ungueltige Eingabe legt weder Tenant noch Nummer an", async () => {
  for (const [fall, { body, ...umgebung }, status, kennung] of ONBOARD_FEHLERTABELLE) {
    const { store, runner } = await makePgTestStore();
    const bestandVorher = bestandAus(await bestandVon(store));
    const app = await onboardTabellenApp({ store, ...umgebung });
    try {
      const antwort = await app.senden("/api/onboard", body);
      assert.equal(antwort.status, status, `${fall}: Status wie heute`);
      assert.deepEqual(antwort.body, { error: kennung }, `${fall}: error ist die Kennung ${kennung}`);
      assert.match(antwort.body.error, KENNUNG, `${fall}: error ist eine Kennung`);
      if (status === HTTP_BAD_REQUEST)
        assert.deepEqual(bestandAus(await frischGeladen(store, runner)), bestandVorher, `${fall}: Tenants und Nummern unveraendert`);
    } finally {
      await app.close();
    }
  }
});

test("Fehlertabelle POST /api/onboard: gemergter Zweit-sub gibt 409 mit der Kennung sub_already_merged", async () => {
  const { store } = await storeMitGemergtemZweitSub();
  const app = await onboardTabellenApp({ store });
  try {
    const antwort = await app.senden("/api/onboard", { idpSubject: SUB_2 });
    assert.deepEqual(
      antwort,
      { status: HTTP_CONFLICT, body: { error: "sub_already_merged" } },
      "error ist die Kennung sub_already_merged",
    );
  } finally {
    await app.close();
  }
});

test("Fehlertabelle POST /api/onboard/retry: ungueltige tenantId und fehlender Subscriber geben Kennungen", async () => {
  const { store } = await makePgTestStore();
  const app = await onboardTabellenApp({ store });
  try {
    assert.deepEqual(
      await app.senden("/api/onboard/retry", { tenantId: "t mit leer" }),
      { status: HTTP_BAD_REQUEST, body: { error: "invalid_tenant_id" } },
      "ungueltige tenantId: 400 invalid_tenant_id",
    );
    assert.deepEqual(
      await app.senden("/api/onboard/retry", { tenantId: "t_ohne_abo" }),
      { status: HTTP_FORBIDDEN, body: { error: "no_verified_subscriber" } },
      "ohne aktiven, verifizierten Subscriber: 403 no_verified_subscriber",
    );
  } finally {
    await app.close();
  }
});

test("Fehlertabelle POST /api/onboard/retry: je Ablehnungsgrund Status wie heute und der Grund als Kennung", async () => {
  for (const [grund, status, kennung] of WIEDERHOLUNG_FEHLERTABELLE) {
    const { store } = await makePgTestStore();
    await store.setKycLevel(BOOTSTRAP_TENANT_ID, KYC_OUTBOUND_MIN);
    const app = await onboardTabellenApp({ store, retryErgebnis: { ok: false, fehler: grund } });
    try {
      const antwort = await app.senden("/api/onboard/retry", { tenantId: BOOTSTRAP_TENANT_ID });
      assert.equal(antwort.status, status, `${grund}: Status wie heute`);
      assert.deepEqual(antwort.body, { error: kennung }, `${grund}: error ist die Kennung ${kennung}`);
      assert.match(antwort.body.error, KENNUNG, `${grund}: error ist eine Kennung`);
    } finally {
      await app.close();
    }
  }
});

test("POST /api/onboard/retry: Fehlschlag ohne Grund antwortet 400 mit der Kennung retry_rejected", async () => {
  const { store } = await makePgTestStore();
  await store.setKycLevel(BOOTSTRAP_TENANT_ID, KYC_OUTBOUND_MIN);
  const app = await onboardTabellenApp({ store, retryErgebnis: { ok: false, fehler: {} } });
  try {
    const antwort = await app.senden("/api/onboard/retry", { tenantId: BOOTSTRAP_TENANT_ID });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, "Fehlschlag ohne Grund wird mit 400 abgelehnt");
    assert.deepEqual(antwort.body, { error: "retry_rejected" }, "error ist die Ersatzkennung retry_rejected");
  } finally {
    await app.close();
  }
});
