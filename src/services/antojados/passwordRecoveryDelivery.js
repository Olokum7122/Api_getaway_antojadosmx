'use strict';
/**
 * passwordRecoveryDelivery.js — Entrega de Códigos de Recuperación
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Autenticación (Auth)
 * RESPONSABLE:  Normalizar canal de entrega, enmascarar datos de contacto
 *               y entregar el código de recuperación por el transporte
 *               configurado (webhook propio, Resend o Gmail por HTTPS).
 *
 * NO HACE:
 *   - No consulta BD (lo hace authResolver)
 *   - No valida códigos (lo hace authResolver)
 *   - No decide si la solicitud se persiste (lo hace authResolver)
 *
 * FUNCIONES:
 *   normalizeChannel              → normaliza 'email' | 'sms'
 *   resolveTarget                 → obtiene target + masked según canal
 *   isDirectCodeAllowed           → bandera dev, NUNCA en producción
 *   resolveTransport              → elige transporte según entorno
 *   describeDeliveryConfiguration → estado de config sin exponer secretos
 *   postWebhook                   → POST al webhook configurado
 *   postResend                    → POST a la API de Resend
 *   deliverRecoveryCode           → orquesta entrega con manejo de errores
 *
 * CONFIGURACIÓN (variables de entorno, en orden de precedencia):
 *   email: PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL  → webhook genérico
 *   email: PASSWORD_RECOVERY_RESEND_API_KEY     → Resend por HTTPS (sin deps)
 *   email: PASSWORD_RECOVERY_GOOGLE_CLIENT_ID, PASSWORD_RECOVERY_GOOGLE_CLIENT_SECRET,
 *          PASSWORD_RECOVERY_GOOGLE_REFRESH_TOKEN → Gmail API con OAuth 2.0
 *   sms:   PASSWORD_RECOVERY_SMS_WEBHOOK_URL    → webhook genérico
 *   común: PASSWORD_RECOVERY_WEBHOOK_TOKEN      → Bearer del webhook
 *   común: PASSWORD_RECOVERY_MAIL_FROM          → remitente (Resend)
 *   dev:   PASSWORD_RECOVERY_ALLOW_DIRECT_CODE  → ignorada si NODE_ENV=production
 *
 * FALLO CERRADO: sin transporte configurado devuelve 'provider_not_configured'
 * y el resolver responde 503 sin filtrar el código. Nunca hay envío implícito.
 *
 * REFERENCIAS:
 *   - authResolver.js (requestPasswordRecovery)
 * ══════════════════════════════════════════════════════════════════════════════
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_ENDPOINT = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const DEFAULT_MAIL_FROM = 'AntojadosMX <no-reply@antojadosmx.mx>';

function normalizeChannel(channel) {
  const value = String(channel || '').trim().toLowerCase();
  if (value === 'sms') return 'sms';
  if (value === 'email' || value === 'correo') return 'email';
  return 'email';
}

function maskEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  const [user, domain] = value.split('@');
  if (!user || !domain) return null;
  return `${user.slice(0, 2)}***@${domain}`;
}

function maskPhone(phone) {
  const value = String(phone || '').trim();
  if (!value) return null;
  return `${value.slice(0, Math.max(0, value.length - 4)).replace(/\d/g, '*')}${value.slice(-4)}`;
}

function resolveTarget({ channel, email, phone_e164 }) {
  if (channel === 'sms') {
    const phone = String(phone_e164 || '').trim();
    return {
      target: phone || null,
      masked: maskPhone(phone),
    };
  }

  const rawEmail = String(email || '').trim().toLowerCase();
  return {
    target: rawEmail || null,
    masked: maskEmail(rawEmail),
  };
}

function isProduction() {
  return String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

/**
 * La bandera de desarrollo devuelve el código en el cuerpo de la respuesta HTTP.
 * En producción eso permite resetear una cuenta ajena sin acceso al buzón, así
 * que se ignora por entorno y no por valor: la variable puede estar puesta en el
 * .env y aun así no tener efecto con NODE_ENV=production.
 */
function isDirectCodeAllowed() {
  if (isProduction()) return false;
  return String(process.env.PASSWORD_RECOVERY_ALLOW_DIRECT_CODE || '').trim().toLowerCase() === 'true';
}

function resolveTransport(channel) {
  if (channel === 'sms') {
    const url = String(process.env.PASSWORD_RECOVERY_SMS_WEBHOOK_URL || '').trim();
    return url ? { kind: 'webhook', provider: 'sms_webhook', url } : null;
  }

  const webhookUrl = String(process.env.PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL || '').trim();
  if (webhookUrl) return { kind: 'webhook', provider: 'email_webhook', url: webhookUrl };

  const resendKey = String(process.env.PASSWORD_RECOVERY_RESEND_API_KEY || '').trim();
  if (resendKey) return { kind: 'resend', provider: 'resend', apiKey: resendKey };

  const clientId = String(process.env.PASSWORD_RECOVERY_GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.PASSWORD_RECOVERY_GOOGLE_CLIENT_SECRET || '').trim();
  const refreshToken = String(process.env.PASSWORD_RECOVERY_GOOGLE_REFRESH_TOKEN || '').trim();
  if (clientId && clientSecret && refreshToken) {
    return { kind: 'gmail', provider: 'gmail', clientId, clientSecret, refreshToken };
  }

  return null;
}

/**
 * Diagnóstico sin secretos: dice qué transporte resolvería cada canal hoy.
 * Se usa para verificar la configuración sin enviar nada.
 */
function describeDeliveryConfiguration() {
  const channels = ['email', 'sms'];
  const out = {};
  for (const channel of channels) {
    const transport = resolveTransport(channel);
    out[channel] = transport
      ? { configured: true, provider: transport.provider }
      : { configured: false, provider: null };
  }
  out.direct_code_allowed = isDirectCodeAllowed();
  out.production = isProduction();
  out.mail_from = String(process.env.PASSWORD_RECOVERY_MAIL_FROM || '').trim() || DEFAULT_MAIL_FROM;
  return out;
}

async function postWebhook(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.PASSWORD_RECOVERY_WEBHOOK_TOKEN
        ? { Authorization: `Bearer ${process.env.PASSWORD_RECOVERY_WEBHOOK_TOKEN}` }
        : {}),
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!response.ok) {
    const error = new Error(`Proveedor recovery HTTP ${response.status}`);
    error.providerResponse = data;
    throw error;
  }

  return data || {};
}

async function postResend({ apiKey, to, code, recoveryRequestId, userId }) {
  const mailFrom = String(process.env.PASSWORD_RECOVERY_MAIL_FROM || '').trim() || DEFAULT_MAIL_FROM;
  const response = await fetch(RESEND_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      from: mailFrom,
      to: [to],
      subject: 'Tu código de recuperación AntojadosMX',
      text: `Tu codigo de recuperacion AntojadosMX es ${code}. Expira en 15 minutos.`,
      headers: {
        'X-Entity-Ref-ID': String(recoveryRequestId || ''),
      },
    }),
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!response.ok) {
    const error = new Error(`Proveedor recovery Resend HTTP ${response.status}`);
    error.providerResponse = data;
    throw error;
  }

  return data || {};
}

async function postGmail({ clientId, clientSecret, refreshToken, to, code }) {
  if (/[\r\n]/.test(to)) throw new Error('Dirección de correo inválida.');
  const tokenResponse = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!tokenResponse.ok) throw new Error(`OAuth de Google HTTP ${tokenResponse.status}`);
  const token = await tokenResponse.json();
  if (!token.access_token) throw new Error('OAuth de Google no devolvió un token de acceso.');

  const message = [
    `To: ${to}`,
    'Subject: Tu codigo de recuperacion AntojadosMX',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    `Tu codigo de recuperacion AntojadosMX es ${code}. Expira en 15 minutos.`,
  ].join('\r\n');
  const response = await fetch(GMAIL_SEND_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.access_token}` },
    body: JSON.stringify({ raw: Buffer.from(message, 'utf8').toString('base64url') }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Proveedor recovery Gmail HTTP ${response.status}`);
  const data = await response.json();
  if (!data.id) throw new Error('Gmail no devolvió un identificador de envío.');
  return { id: data.id };
}

async function deliverRecoveryCode({ channel, target, code, recoveryRequestId, userId }) {
  const normalizedChannel = normalizeChannel(channel);

  if (!target) {
    return {
      status: 'missing_target',
      provider: null,
      providerMessageId: null,
      rawResponse: null,
      error: normalizedChannel === 'sms'
        ? 'La cuenta no tiene telefono para SMS.'
        : 'No se recibio correo de destino para enviar el codigo.',
    };
  }

  const transport = resolveTransport(normalizedChannel);

  if (!transport) {
    const allowDirectCode = isDirectCodeAllowed();
    return {
      status: allowDirectCode ? 'dev_direct_response' : 'provider_not_configured',
      provider: null,
      providerMessageId: null,
      rawResponse: null,
      error: allowDirectCode
        ? null
        : `No hay transporte de ${normalizedChannel} configurado.`,
    };
  }

  try {
    const response = transport.kind === 'gmail'
      ? await postGmail({ ...transport, to: target, code })
      : transport.kind === 'resend'
      ? await postResend({
        apiKey: transport.apiKey,
        to: target,
        code,
        recoveryRequestId,
        userId,
      })
      : await postWebhook(transport.url, {
        channel: normalizedChannel,
        to: target,
        code,
        recovery_request_id: recoveryRequestId,
        user_id: userId,
        app: 'AntojadosMX',
        message: `Tu codigo de recuperacion AntojadosMX es ${code}. Expira en 15 minutos.`,
      });

    return {
      status: 'sent',
      provider: transport.provider,
      providerMessageId: response.message_id || response.id || null,
      rawResponse: response,
      error: null,
    };
  } catch (error) {
    return {
      status: 'failed',
      provider: transport.provider,
      providerMessageId: null,
      rawResponse: error.providerResponse || null,
      error: error.message,
    };
  }
}

module.exports = {
  deliverRecoveryCode,
  normalizeChannel,
  resolveTarget,
  resolveTransport,
  isDirectCodeAllowed,
  describeDeliveryConfiguration,
};
