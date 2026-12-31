import { clickBody, mayCount, visitQuery } from "./statistik-core.js";

const PIRSCH = "https://api.pirsch.io";
const settings = document.querySelector("[data-statistik-code]")?.dataset;
const onCountedSite = settings?.statistikDomain === window.location.hostname;
let visitCounted = false;

const page = () => ({ address: window.location.href, title: document.title, referrer: document.referrer });
const allowed = () => mayCount(window.hermesConsent?.get());

async function send(path, options) {
  try {
    await fetch(`${PIRSCH}${path}`, { mode: "no-cors", credentials: "omit", keepalive: true, ...options });
  } catch {
    return;
  }
}

function countVisit() {
  if (visitCounted || !allowed()) return;
  visitCounted = true;
  void send(`/hit?${visitQuery({ code: settings.statistikCode, page: page(), now: Date.now() })}`);
}

function countClick({ target }) {
  const element = target.closest("[data-statistik-ereignis]");
  if (!element || !allowed()) return;
  const { statistikEreignis: name, statistikTarif: tarif } = element.dataset;
  const details = tarif ? { Tarif: tarif } : {};
  void send("/event", { method: "POST", body: clickBody({ code: settings.statistikCode, page: page(), name, details }) });
}

if (onCountedSite) {
  document.addEventListener("hermes:consent", countVisit);
  document.addEventListener("click", countClick, true);
  countVisit();
}
