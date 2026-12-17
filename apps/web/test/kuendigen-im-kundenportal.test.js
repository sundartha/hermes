import { test } from "node:test";
import assert from "node:assert/strict";

import * as api from "../src/lib/api.js";
import * as subscribe from "../src/lib/subscribe.js";
import { withLang } from "./lang-helper.js";

const KUENDIGEN_IM_PORTAL = "/api/self-service/billing/portal?ziel=kuendigen";

test("Verträge hier kündigen: der Link zeigt auf die Portal-Route mit ziel=kuendigen", () => {
  assert.equal(
    api.BILLING_PORTAL_CANCEL_PATH,
    KUENDIGEN_IM_PORTAL,
    "api.js nennt den Kündigungs-Direktlink ins Kundenportal als BILLING_PORTAL_CANCEL_PATH",
  );
});

test("Verträge hier kündigen: Beschriftung deutsch wörtlich, englisch Cancel contracts here", () => {
  assert.equal(subscribe.CANCEL_BUTTON_LABEL, "Verträge hier kündigen", "deutscher Wortlaut des Kündigungslinks");
  withLang("de", () => assert.equal(subscribe.cancelButtonLabel(), "Verträge hier kündigen"));
  withLang("en", () => assert.equal(subscribe.cancelButtonLabel(), "Cancel contracts here"));
});

test("Verträge hier kündigen: es gibt keinen zweistufigen Kündigungsdialog und keinen Knopf Fortsetzen mehr", () => {
  const dialog = ["wireCancelControls", "cancelConfirmText", "CONFIRM_CANCEL_BUTTON_LABEL", "confirmCancelButtonLabel", "RESUME_BUTTON_LABEL", "resumeButtonLabel"];
  assert.deepEqual(
    dialog.filter((name) => name in subscribe),
    [],
    "subscribe.js bietet weder Bestätigungsstufe noch Fortsetzen an",
  );
  assert.deepEqual(
    ["startBillingCancel", "startBillingResume"].filter((name) => name in api),
    [],
    "api.js ruft die gelöschten Routen cancel und resume nicht mehr auf",
  );
});
