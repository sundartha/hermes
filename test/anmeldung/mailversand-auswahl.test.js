import { test } from "node:test";
import assert from "node:assert/strict";
import { selectMailer } from "../../src/wiring/web-login.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const VERSENDER = {
  _makeBrevoMailer: () => ({ name: "Brevo" }),
  _makeSmtpMailer: () => ({ name: "SMTP" }),
};

for (const { fall, brevoApiKey, smtpHost, erwartet } of [
  { fall: "Nur Brevo eingerichtet: Mails gehen über Brevo", brevoApiKey: "brevo-key", smtpHost: "", erwartet: "Brevo" },
  { fall: "Nur SMTP eingerichtet: Mails gehen über SMTP", brevoApiKey: "", smtpHost: "smtp.zoho.eu", erwartet: "SMTP" },
  { fall: "Brevo und SMTP eingerichtet: Mails gehen über Brevo", brevoApiKey: "brevo-key", smtpHost: "smtp.zoho.eu", erwartet: "Brevo" },
  { fall: "Nichts eingerichtet: Es gibt keinen Versender", brevoApiKey: "", smtpHost: "", erwartet: null },
]) {
  test(fall, () => {
    const versender = selectMailer(withConfigNamespaces({ brevoApiKey, smtpHost }), VERSENDER);
    assert.equal(versender && versender.name, erwartet);
  });
}
