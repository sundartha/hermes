import { currentAnchor } from "../../lib/home-anchors.js";
import "./einrasten.js";
import { halteSprungmarke } from "./sprungmarke.js";

const anker = currentAnchor(location.hash);
if (anker) history.replaceState(history.state, "", `#${anker}`);
halteSprungmarke();
import("./desktop.js");
