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

test("SMTP: ein PDF kommt mit Dateiname, Typ und unverändertem Inhalt als Anhang an", async () => {
  const { mailer, verschickt } = smtpNachbau();

  await mailer.sendMail({ to: EMPFAENGER, subject: "s", text: "t", anhang: { name: "AGB.pdf", inhalt: "JVBERi0=" } });

  const [{ attachments }] = verschickt;
  assert.deepEqual(
    attachments.map(({ filename, contentType, content }) => ({ filename, contentType, content })),
    [{ filename: "AGB.pdf", contentType: "application/pdf", content: "JVBERi0=" }],
  );
});
