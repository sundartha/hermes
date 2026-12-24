import { createHmac } from "node:crypto";

export const mandantenTokenFuer = ({ geheimnis, mandant }) => createHmac("sha256", geheimnis).update(`v1:${mandant}`).digest("hex");
