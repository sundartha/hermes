import { extractText, getDocumentProxy } from "unpdf";

export async function pdfText({ inhalt }) {
  const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(inhalt, "base64")));
  const { text: seiten } = await extractText(pdf);
  return seiten.join("\n").replace(/([-/])\n/g, "$1");
}
