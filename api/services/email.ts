interface PasswordResetEmail {
  to: string;
  name: string;
  token: string;
}

export class EmailConfigurationError extends Error {
  constructor() {
    super('RESEND_API_KEY, RESET_EMAIL_FROM, and a valid HTTPS APP_URL must be configured');
    this.name = 'EmailConfigurationError';
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export async function sendPasswordResetEmail(message: PasswordResetEmail): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESET_EMAIL_FROM;
  const configuredAppUrl = process.env.APP_URL;
  if (!apiKey || !from || !configuredAppUrl) throw new EmailConfigurationError();

  let resetUrlValue: URL;
  try {
    const appUrl = new URL(configuredAppUrl);
    if (appUrl.protocol !== 'https:') throw new Error('APP_URL must use HTTPS');
    resetUrlValue = new URL('/reset-password', appUrl);
    // Fragment is not sent to HTTP servers, so the token stays out of access logs.
    resetUrlValue.hash = `token=${encodeURIComponent(message.token)}`;
  } catch {
    throw new EmailConfigurationError();
  }

  const name = escapeHtml(message.name);
  const resetUrl = escapeHtml(resetUrlValue.toString());
  const token = escapeHtml(message.token);
  await sendEmail(apiKey, from, message.to, 'Recuperação de senha — IronPlate', `
    <h1>Recuperação de senha</h1>
    <p>Olá, ${name}.</p>
    <p>Use o botão abaixo para continuar. O código expira em 15 minutos.</p>
    <p><a href="${resetUrl}">Redefinir minha senha</a></p>
    <p>Código de recuperação:</p>
    <p style="font-family: monospace; word-break: break-all">${token}</p>
    <p>Se você não solicitou a alteração, ignore esta mensagem.</p>
  `);
}

export async function sendRegistrationCode(to: string, code: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESET_EMAIL_FROM;
  if (!apiKey || !from) throw new EmailConfigurationError();
  await sendEmail(apiKey, from, to, 'Confirme seu e-mail — IronPlate', `
    <h1>Confirme seu e-mail</h1>
    <p>Cole este código no cadastro do IronPlate. Ele expira em 15 minutos.</p>
    <p style="font-family: monospace; word-break: break-all">${escapeHtml(code)}</p>
    <p>Se você não solicitou um cadastro, ignore esta mensagem.</p>
  `);
}

async function sendEmail(apiKey: string, from: string, to: string, subject: string, html: string): Promise<void> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, html }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Email provider rejected request (${response.status})`);
  }
}
