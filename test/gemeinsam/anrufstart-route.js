import express from "express";

import anfrageMitFrist from "./anfrage-mit-frist.mjs";
import { vorspannDiAttrappe } from "./vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

export const MANDANT = "T";
export const ABSENDER = "+491700000000";

export const freieFahrt = {
  name: "freie-fahrt",
  run: (ctx) => {
    Object.assign(ctx, {
      tenantId: MANDANT,
      outboundProvider: "telnyx",
      fromNumber: ABSENDER,
      requestedBy: "test",
      maxDur: 60,
      reserveCents: 60,
    });
    return null;
  },
};

const routenKonfiguration = (withConfigNamespaces) =>
  withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: true,
    publicUrl: "http://127.0.0.1:1",
    telnyxCallControlAppId: "cc_app_7028",
    elevenLabsInbound: {
      scope: "allowlist",
      tenantIds: [MANDANT],
      sipUser: "sip-user-7028",
      sipPassword: "p".repeat(40),
      initWebhookToken: "t".repeat(40),
    },
  });

function sendeAnruf(port, koerper) {
  return new Promise((loese, wirf) => {
    const ziel = { host: "127.0.0.1", port, path: "/api/calls", method: "POST", headers: { "content-type": "application/json" } };
    const lies = (antwort) => {
      let roh = "";
      antwort.on("data", (teil) => (roh += teil));
      antwort.on("end", () => loese({ status: antwort.statusCode, body: JSON.parse(roh) }));
    };
    const anfrage = anfrageMitFrist(ziel, lies);
    anfrage.on("error", wirf);
    anfrage.end(JSON.stringify(koerper));
  });
}

let nummer = 70_281_000;

const nummerFuerJedenAbsender = async () => ({ providerAgentPhoneNumberId: "phnum_7028" });

export async function starteAnrufRoute({ makeCallRoutes, speicher, jetztMs, tor = freieFahrt, numberRecordByE164 = nummerFuerJedenAbsender }) {
  const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
  const { makeLeitungsplaetze } = await import("./leitungsplaetze-im-speicher.js");
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store: { ...speicher, numberRecordByE164 },
      leitungsplaetze: makeLeitungsplaetze(),
      callQuotaDenial: async () => null,
      config: routenKonfiguration(withConfigNamespaces),
      audit: () => {},
      outboundGates: [tor],
      voiceControl: () => ({}),
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      anrufstart: { uhr: { jetztMs, warte: async () => {} }, einreihen: async () => true },
      tenant: { requestTenant: () => MANDANT, requireTenant: () => MANDANT, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  const zeilen = [];
  const { log, warn, error } = console;
  console.log = console.warn = console.error = (...teile) => zeilen.push(teile.join(" "));
  const anlegen = (objective, zusatz = {}) => {
    nummer += 1;
    return sendeAnruf(server.address().port, { to: `+4915${nummer}`, objective, opening_sentence: satzAusAuftrag(objective), ...zusatz });
  };
  const schliesse = async () => {
    Object.assign(console, { log, warn, error });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return { anlegen, zeilen, schliesse, ziel: () => `+4915${nummer}` };
}
