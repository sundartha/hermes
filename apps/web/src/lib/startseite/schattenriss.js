const FARBE = /(fill|stroke)="(?!none")[^"]*"/g;
const KENNUNG = /( id="|href="#)([^"]+)"/g;

export const schattenriss = (zeichnung) => zeichnung.replace(FARBE, '$1="#000"').replace(KENNUNG, '$1$2-riss"');
