import { extractText, getDocumentProxy, getResolvedPDFJS } from "unpdf";

const oeffnen = ({ inhalt }) => getDocumentProxy(new Uint8Array(Buffer.from(inhalt, "base64")));

export async function pdfText(anhang) {
  const pdf = await oeffnen(anhang);
  const { text: seiten } = await extractText(pdf);
  return seiten.join("\n").replace(/([-/])\n/g, "$1");
}

export async function pdfFenstertitel(anhang) {
  const pdf = await oeffnen(anhang);
  const zeigtTitel = (await pdf.getViewerPreferences())?.get("DisplayDocTitle") === true;
  const { info } = await pdf.getMetadata();
  return zeigtTitel ? info.Title : `Dateiname ${anhang.name}`;
}

async function linienDer(seite) {
  const { OPS } = await getResolvedPDFJS();
  const { fnArray, argsArray } = await seite.getOperatorList();
  const formen = argsArray.filter((_, stelle) => fnArray[stelle] === OPS.constructPath);
  return formen.map(([, , { 0: links, 1: oben, 2: rechts, 3: unten }]) => ({ links, rechts, oben, unten }));
}

export async function pdfSeiten(anhang) {
  const pdf = await oeffnen(anhang);
  const seiten = await Promise.all(Array.from({ length: pdf.numPages }, (_, stelle) => pdf.getPage(stelle + 1)));
  return Promise.all(
    seiten.map(async (seite) => {
      const [, , breite, hoehe] = seite.view;
      const { items } = await seite.getTextContent();
      const zeilen = new Map();
      for (const { str: text, width, transform } of items.filter(({ str }) => str.trim())) {
        const [groesse, , , , links, vonUnten] = transform;
        const bisher = zeilen.get(vonUnten) ?? { text: "", groesse, links, rechts: 0, grundlinie: hoehe - vonUnten };
        zeilen.set(vonUnten, { ...bisher, text: bisher.text + text, rechts: Math.max(bisher.rechts, links + width) });
      }
      return { breite, hoehe, zeilen: [...zeilen.values()], linien: await linienDer(seite) };
    }),
  );
}
