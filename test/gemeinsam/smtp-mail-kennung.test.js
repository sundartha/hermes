import { test } from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { makeSmtpMailer } from "../../src/betrieb/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const ABSENDER = "absender@smtp-kennung.invalid";
const EMPFAENGER = "kunde@smtp-kennung.invalid";

function smtpConfig() {
  return withConfigNamespaces({
    brevoApiKey: "",
    smtpHost: "127.0.0.1",
    smtpPort: 587,
    smtpUser: "smtp-kennung",
    smtpPassword: "smtp-kennung",
    mailFrom: ABSENDER,
  });
}

function smtpNachbau() {
  const verschickt = [];
  const _nodemailer = {
    createTransport: () => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (mail) => {
          const info = await transport.sendMail(mail);
          verschickt.push(JSON.parse(info.message));
          return info;
        },
      };
    },
  };
  return { mailer: makeSmtpMailer(smtpConfig(), { _nodemailer }), verschickt };
}

test("SMTP: sendMail gibt die messageId zurück, die nodemailer der verschickten Mail gegeben hat, damit sie als Nachweis gespeichert werden kann", async () => {
  const { mailer, verschickt } = smtpNachbau();

  const antwort = await mailer.sendMail({ to: EMPFAENGER, subject: "Vertragsbestätigung", text: "Vertragstext", idempotencyKey: "kundenmail-1" });

  assert.equal(verschickt.length, 1, "Testaufbau: genau eine Mail ging an nodemailer");
  assert.match(String(antwort?.messageId), /^<.+@.+>$/, `sendMail gibt die messageId zurück: ${JSON.stringify(antwort)}`);
  assert.equal(antwort.messageId, verschickt[0].messageId, "es ist die messageId der verschickten Mail");
});

test("SMTP: ein PDF kommt beim Empfänger mit Dateiname, Typ und unverändertem Inhalt als Anhang an", async () => {
  const versandfertig = [];
  const _nodemailer = {
    createTransport: () => {
      const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
      return {
        sendMail: async (mail) => {
          const info = await transport.sendMail(mail);
          versandfertig.push(info.message.toString("utf8"));
          return info;
        },
      };
    },
  };
  const inhalt = Buffer.from("%PDF-1.3").toString("base64");

  await makeSmtpMailer(smtpConfig(), { _nodemailer }).sendMail({ to: EMPFAENGER, subject: "s", text: "t", anhang: { name: "AGB.pdf", inhalt } });

  const [anhang = ""] = versandfertig[0].split(/\r?\n--/).filter((teil) => teil.includes("Content-Disposition: attachment"));
  const [kopf, koerper = ""] = anhang.split(/\r?\n\r?\n/);
  assert.match(kopf, /Content-Type: application\/pdf; name=AGB\.pdf/);
  assert.match(kopf, /filename=AGB\.pdf/);
  assert.equal(Buffer.from(koerper, "base64").toString("utf8"), "%PDF-1.3");
});
