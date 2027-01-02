import { CONTACT_EMAIL, SITE_URL, talkTimeFact } from "./agent-docs.js";
import { PLAN_CATALOG } from "./plans.js";
import { talkTimeSentence } from "./subscribe.js";

const CENTS_PER_EURO = 100;
const PRICE_DECIMALS = 2;
const HOME_URL = `${SITE_URL}/`;
const COMPANY_ID = `${HOME_URL}#org`;
const COMPANY_PROFILES = ["https://www.linkedin.com/company/sundartha/"];

export function homeStructuredData(description, lang = "en") {
  return {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": COMPANY_ID, name: "Sundartha", url: HOME_URL, email: CONTACT_EMAIL, logo: `${SITE_URL}/apple-touch-icon.png`, sameAs: COMPANY_PROFILES },
      { "@type": "WebSite", name: "Sundartha", alternateName: "Hermes by Sundartha", url: HOME_URL, publisher: { "@id": COMPANY_ID } },
      {
        "@type": "SoftwareApplication",
        name: "Hermes by Sundartha",
        url: HOME_URL,
        description,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        publisher: { "@id": COMPANY_ID },
        offers: PLAN_CATALOG.map((plan) => ({
          "@type": "Offer",
          name: plan.name,
          price: (plan.amountCents / CENTS_PER_EURO).toFixed(PRICE_DECIMALS),
          priceCurrency: plan.currency.toUpperCase(),
          description: lang === "en" ? talkTimeFact(plan) : talkTimeSentence(plan, lang),
        })),
      },
    ],
  };
}
