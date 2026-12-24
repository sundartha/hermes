import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import nodemailer from "nodemailer";
import { buildTransporter, makeSmtpMailer } from "../../src/betrieb/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

function smtpCommandName(line) {
  return line.split(" ")[0].toUpperCase();
}

function startSmtpOhneStarttls() {
  const seen = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.write("220 lernvertrag-fake ready\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (line === "") continue;
        const cmd = smtpCommandName(line);
        seen.push(cmd);
        if (cmd === "EHLO") socket.write("250-lernvertrag-fake\r\n250 STARTTLS\r\n");
        else if (cmd === "STARTTLS") socket.write("502 Command not implemented\r\n");
        else if (cmd === "QUIT") socket.write("221 bye\r\n");
        else socket.write("250 OK\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port }));
  });
}

function smtpConfig(port) {
  return withConfigNamespaces({
    brevoApiKey: "",
    smtpHost: "127.0.0.1",
    smtpPort: port,
    smtpUser: "lernvertrag-user",
    smtpPassword: "lernvertrag-pass",
    mailFrom: "absender@sundartha.example",
  });
}

test("SEC-P2: nodemailer stellt die von smtp-mail.js benutzte Aufrufform bereit", async () => {
  const { server, port } = await startSmtpOhneStarttls();
  try {
    assert.equal(typeof nodemailer.createTransport, "function");

    const transporter = buildTransporter(smtpConfig(port), nodemailer);
    assert.equal(typeof transporter.sendMail, "function");
    assert.equal(typeof transporter.verify, "function");

    const mailer = makeSmtpMailer(smtpConfig(port));
    assert.equal(typeof mailer.sendMail, "function");
  } finally {
    server.close();
  }
});

test("SEC-P2: requireTLS verhindert den Klartext-Versand - kein DATA erreicht den Server", async () => {
  const { server, seen, port } = await startSmtpOhneStarttls();
  try {
    const mailer = makeSmtpMailer(smtpConfig(port));
    await assert.rejects(
      mailer.sendMail({ to: "empfaenger@sundartha.example", subject: "s", text: "t" }),
      (err) => {
        assert.equal(err.code, "ETLS");
        return true;
      },
    );
    assert.ok(seen.includes("EHLO"));
    assert.ok(seen.includes("STARTTLS"));
    assert.ok(!seen.includes("DATA"));
  } finally {
    server.close();
  }
});

function transportOptionenFuer(port) {
  const calls = [];
  const fakeNodemailer = {
    createTransport(opts) {
      calls.push(opts);
      return {};
    },
  };
  buildTransporter(smtpConfig(port), fakeNodemailer);
  assert.equal(calls.length, 1, "genau ein Transporter");
  return calls[0];
}

for (const [port, erwartet] of [
  [465, { secure: true, requireTLS: false }],
  [587, { secure: false, requireTLS: true }],
  [25, { secure: false, requireTLS: true }],
]) {
  test(`SMTP-Port ${port}: Verbindung mit secure=${erwartet.secure}, requireTLS=${erwartet.requireTLS}`, () => {
    const opts = transportOptionenFuer(port);
    assert.equal(opts.port, port);
    assert.equal(opts.secure, erwartet.secure);
    assert.equal(opts.requireTLS, erwartet.requireTLS);
  });
}

for (const { fall, inhalt } of [
  { fall: "mit HTML-Fassung: Text und HTML gehen beide raus", inhalt: { text: "Hallo", html: "<p>Hallo</p>" } },
  { fall: "ohne HTML-Fassung: das Feld für HTML fehlt ganz", inhalt: { text: "Hallo" } },
]) {
  test(`SMTP-Mail ${fall}`, async () => {
    const verschickt = [];
    const _nodemailer = { createTransport: () => ({ sendMail: async (mail) => verschickt.push(mail) }) };
    const umschlag = { to: "empfaenger@sundartha.example", subject: "s" };

    await makeSmtpMailer(smtpConfig(587), { _nodemailer }).sendMail({ ...umschlag, ...inhalt });

    assert.deepEqual(verschickt, [{ from: "absender@sundartha.example", ...umschlag, ...inhalt }]);
  });
}
