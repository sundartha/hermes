const ATEMPAUSE_MS = 1200;

export function neueWiedergabe({ letzterHalt, fahreZu, beimWechsel }) {
  let zustand = "frei";
  let hier = null;
  let unterwegs = null;
  let gewartet = 0;

  const spielt = () => zustand === "spielt";
  const wartet = () => spielt() && unterwegs === null;

  const wechsle = (neu) => {
    unterwegs = null;
    if (neu === zustand) return;
    zustand = neu;
    beimWechsel(spielt());
  };

  return {
    spielt,
    wartet,
    angehalten: () => zustand === "angehalten",
    spiele() {
      wechsle("spielt");
      gewartet = ATEMPAUSE_MS;
    },
    halteAn: () => wechsle("angehalten"),
    brichAb: () => wechsle("frei"),
    kommtAn(halt) {
      const wieErwartet = halt === (unterwegs ?? hier ?? halt);
      if (halt !== hier) gewartet = 0;
      hier = halt;
      unterwegs = null;
      if (!wieErwartet || halt === letzterHalt) wechsle("frei");
    },
    weiter(ms, { halt, fertig }) {
      if (!wartet() || halt === null) return;
      gewartet = fertig ? gewartet + ms : 0;
      if (gewartet < ATEMPAUSE_MS) return;
      unterwegs = halt + 1;
      fahreZu(unterwegs);
    },
  };
}
