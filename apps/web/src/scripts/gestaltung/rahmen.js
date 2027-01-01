import { wireSprachwahl } from "../sprachwahl.js";
import { faerbeUnterDemFuss } from "../startseite/fuss.js";

wireSprachwahl();

const tafelFuss = document.querySelector('body[data-fuss="tafel"] > .fu');
if (tafelFuss) faerbeUnterDemFuss(tafelFuss);
