const SPRECHZEILE = /^tag\.(([a-z])\d)$/;

const clips = (zeilen) => zeilen.map(({ clip }) => clip);

export function neueSprechfolge({ blasen, rampe }) {
  const zeilen = blasen.flatMap(({ texte, ab, da, weg }) =>
    texte.map((schluessel, nummer) => {
      const [, clip, szene] = SPRECHZEILE.exec(schluessel);
      return { clip, szene, von: Math.max(da, ab[nummer]), bis: ab[nummer + 1] ?? weg };
    }),
  );
  const szenen = [...new Set(zeilen.map(({ szene }) => szene))].map((name) => {
    const eigene = zeilen.filter(({ szene }) => szene === name);
    return { name, von: Math.min(...eigene.map(({ von }) => von)) - rampe, bis: Math.max(...eigene.map(({ bis }) => bis)) + rampe };
  });
  const szeneBei = (stand) => szenen.find(({ von, bis }) => stand >= von && stand < bis)?.name;

  return {
    alle: clips(zeilen),
    geradeZuLesen: (stand) => clips(zeilen.filter(({ von, bis }) => stand >= von && stand < bis)),
    neuAufgegangen(vorher, stand) {
      const szene = szeneBei(stand);
      return clips(zeilen.filter((zeile) => zeile.szene === szene && zeile.von > vorher && zeile.von <= stand));
    },
    passtNoch(clip, stand) {
      const zeile = zeilen.find((eine) => eine.clip === clip);
      return zeile.szene === szeneBei(stand) && stand >= zeile.von - rampe;
    },
  };
}
