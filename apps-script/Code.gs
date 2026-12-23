const SENDER_NAME = "Retiro de Carnaval 2027";
const EXPECTED_SECRET_PROPERTY = "APPS_SCRIPT_SECRET";

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const expected = PropertiesService.getScriptProperties().getProperty(EXPECTED_SECRET_PROPERTY);
    if (!expected || !body.secret || !constantTimeEquals_(String(body.secret), expected)) {
      return output_({ ok: false, error: "unauthorized" });
    }
    const required = ["registrationId", "email", "responsibleName", "lodgingName", "amount", "participants"];
    if (required.some(k => body[k] === undefined || body[k] === null || body[k] === "")) {
      return output_({ ok: false, error: "missing_fields" });
    }
    if (!/^\S+@\S+\.\S+$/.test(String(body.email))) {
      return output_({ ok: false, error: "invalid_email" });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const subject = "Inscrição confirmada — Retiro de Carnaval 2027";
      const participantLines = body.participants.map((p, i) =>
        (i + 1) + ". " + escapeHtml_(p.full_name) + (p.whatsapp ? " · " + escapeHtml_(p.whatsapp) : "")
      ).join("<br>");
      const html = '<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;color:#172321">' +
        '<div style="background:#123b35;color:#fff;padding:24px;border-radius:12px 12px 0 0"><h1 style="margin:0;font-size:22px">INSCRIÇÃO CONFIRMADA</h1><p style="margin:8px 0 0">A Última Geração</p></div>' +
        '<div style="padding:24px;border:1px solid #dce5e1;border-top:0;border-radius:0 0 12px 12px">' +
        '<p>Olá, <b>' + escapeHtml_(body.responsibleName) + '</b>! Seu pagamento foi confirmado e sua inscrição está registrada.</p>' +
        '<h3>Dados da inscrição</h3><p><b>Inscrição:</b> ' + escapeHtml_(body.registrationId) +
        '<br><b>Acomodação:</b> ' + escapeHtml_(body.lodgingName) +
        '<br><b>Valor:</b> ' + escapeHtml_(body.amount) +
        '<br><b>Data:</b> 5 a 9 de fevereiro de 2027' +
        '<br><b>Local:</b> Fazenda Rio Grande — Paraná</p>' +
        '<h3>Participantes</h3><p>' + participantLines + '</p>' +
        '<p style="margin-top:24px">Esperamos você!<br><b>Equipe Retiro de Carnaval 2027</b></p></div></div>';
      MailApp.sendEmail({
        to: String(body.email),
        subject: subject,
        htmlBody: html,
        name: SENDER_NAME
      });
      return output_({ ok: true, sent: true });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return output_({ ok: false, error: String(err && err.message || err) });
  }
}

function constantTimeEquals_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function escapeHtml_(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
function output_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
