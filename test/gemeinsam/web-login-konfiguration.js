import { STRIPE_GRUNDUMGEBUNG_GEHEIMNIS, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "./erfundene-geheimnisse.js";

const EINRICHTUNGSGEBUEHR_CENT = 500;

export function webLoginBasisKonfiguration(workosApiBase) {
  return {
    tenancy: { selfServiceEnabled: false, multiTenant: false },
    privacy: { contractEndRetentionDays: 30 },
    auth: {
      workosApiBase,
      oidcClientId: "wl_client",
      oidcClientSecret: "wl_secret",
      sessionSecret: "s",
      adminEmails: [],
      loginRateLimitPerMin: 30,
      sessionTtlSeconds: 3600,
      loginCookieTtlSeconds: 600,
      devLoginEnabled: false,
    },
    server: { publicUrl: "http://localhost", webDistDir: "" },
    provisioning: {},
    billing: {
      paymentEnabled: false,
      stripeSecretKey: STRIPE_GRUNDUMGEBUNG_SCHLUESSEL,
      stripeWebhookSecret: STRIPE_GRUNDUMGEBUNG_GEHEIMNIS,
      stripeApiBase: "http://127.0.0.1:9",
      numberSetupFeeCents: EINRICHTUNGSGEBUEHR_CENT,
    },
    safety: { csrfEnforce: true },
    mail: { smtpHost: "" },
  };
}
