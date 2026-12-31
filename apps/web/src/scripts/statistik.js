import { clickBody, mayCount, visitQuery } from "./statistik-core.js";
import { COUNT_EVENT } from "./statistik-melden.js";

const PIRSCH = "https://api.pirsch.io";
const SEEN_AFTER_MS = 1_000;
const MIDDLE_OF_THE_SCREEN = "-40% 0px";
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

function countEvent({ name, details = {} }) {
  if (!allowed()) return;
  void send("/event", { method: "POST", body: clickBody({ code: settings.statistikCode, page: page(), name, details }) });
}

function countClick({ target }) {
  const element = target.closest("[data-statistik-ereignis]");
  if (!element) return;
  const { statistikEreignis: name, statistikTarif: Tarif, statistikWeg: Weg } = element.dataset;
  countEvent({ name, details: { ...(Tarif && { Tarif }), ...(Weg && { Weg }) } });
}

function countOnceSeen(section) {
  let timer;
  const observer = new IntersectionObserver(
    (entries) => {
      clearTimeout(timer);
      if (!entries.at(-1).isIntersecting) return;
      timer = setTimeout(() => {
        if (!allowed()) return;
        observer.disconnect();
        countEvent({ name: section.dataset.statistikGesehen });
      }, SEEN_AFTER_MS);
    },
    { rootMargin: MIDDLE_OF_THE_SCREEN },
  );
  observer.observe(section);
}

if (onCountedSite) {
  document.addEventListener("hermes:consent", countVisit);
  document.addEventListener("click", countClick, true);
  document.addEventListener(COUNT_EVENT, ({ detail }) => countEvent(detail));
  document.querySelectorAll("[data-statistik-gesehen]").forEach(countOnceSeen);
  countVisit();
}
