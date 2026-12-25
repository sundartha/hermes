import daten from "./sprungmarke.json";

const EINGABEN = ["pointerdown", "touchstart", "wheel", "keydown"];

export function halteSprungmarke() {
  const id = location.hash.slice(1);
  const [aufruf] = performance.getEntriesByType("navigation");
  if (!document.getElementById(id) || aufruf?.type !== "navigate") return;

  const halten = new AbortController();
  const { signal } = halten;
  EINGABEN.forEach((art) => addEventListener(art, () => halten.abort(), { capture: true, passive: true, signal }));

  let gesprungen;
  const springe = () => {
    document.getElementById(id)?.scrollIntoView({ behavior: "instant", block: "start" });
    gesprungen = { oben: scrollY, hoehe: document.body.offsetHeight };
  };

  let laedt = true;
  const geladen = () => setTimeout(() => (laedt = false), daten.nachlaufMs);
  addEventListener("load", geladen, { once: true, signal });
  const gescrollt = () => {
    if (laedt) springe();
    else if (scrollY !== gesprungen.oben && document.body.offsetHeight === gesprungen.hoehe) halten.abort();
  };
  document.addEventListener("scroll", gescrollt, { passive: true, signal });

  const hoehe = new ResizeObserver(springe);
  hoehe.observe(document.body);
  signal.addEventListener("abort", () => hoehe.disconnect());
  springe();
}
