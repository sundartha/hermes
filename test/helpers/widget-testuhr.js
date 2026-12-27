export function testuhr() {
  let jetztMs = 0;
  let nummer = 0;
  const gestellt = new Map();
  const stelle = (wiederholt) => (rueckruf, ms) => {
    nummer += 1;
    gestellt.set(nummer, { rueckruf, faelligMs: jetztMs + ms, abstandMs: wiederholt ? ms : null });
    return nummer;
  };
  const loesche = (kennung) => gestellt.delete(kennung);
  const eineSekunde = () => {
    jetztMs += 1000;
    for (const [kennung, { rueckruf, faelligMs, abstandMs }] of [...gestellt]) {
      if (faelligMs > jetztMs || !gestellt.has(kennung)) continue;
      if (abstandMs === null) gestellt.delete(kennung);
      else gestellt.set(kennung, { rueckruf, faelligMs: jetztMs + abstandMs, abstandMs });
      rueckruf();
    }
  };
  return {
    browser: { setTimeout: stelle(false), clearTimeout: loesche, setInterval: stelle(true), clearInterval: loesche },
    warte: (sekunden) => {
      for (let i = 0; i < sekunden; i += 1) eineSekunde();
    },
  };
}
