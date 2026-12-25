import daten from "./sprungmarke.json";

const EINGABEN = ["pointerdown", "touchstart", "wheel", "keydown"];

export function halteSprungmarke() {
  const ziel = document.getElementById(location.hash.slice(1));
  const [aufruf] = performance.getEntriesByType("navigation");
  if (!ziel || aufruf?.type !== "navigate") return;

  const halten = new AbortController();
  const { signal } = halten;
  EINGABEN.forEach((art) => addEventListener(art, () => halten.abort(), { capture: true, passive: true, signal }));

  let rest = daten.versuche;
  const springe = () => {
    if (rest <= 0) return;
    rest -= 1;
    ziel.scrollIntoView({ behavior: "instant", block: "start" });
  };
  document.addEventListener("scroll", springe, { passive: true, signal });
  const hoehe = new ResizeObserver(springe);
  hoehe.observe(document.body);
  signal.addEventListener("abort", () => hoehe.disconnect());
  springe();
}
