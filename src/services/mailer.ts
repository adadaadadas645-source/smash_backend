import nodemailer from 'nodemailer';
import { config } from '../config';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';

/**
 * One mail to the owner (config.mail.to): through SMTP (Gmail with an App Password) when SMTP_USER and SMTP_PASS are
 * set, else through Resend when RESEND_API_KEY is, else nothing (logged). Never throws: a mail is never worth a failed
 * purchase.
 */
let transport: nodemailer.Transporter | null = null;

export const mailReady = () => !!(config.mail.smtp.user && config.mail.smtp.pass) || !!config.mail.resendKey;

export async function mailOwner(subject: string, html: string, text: string): Promise<boolean> {
  try {
    const { smtp } = config.mail;
    if (smtp.user && smtp.pass) {
      transport ??= nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.port === 465, auth: { user: smtp.user, pass: smtp.pass } });
      await transport.sendMail({ from: config.mail.from || `Satış <${smtp.user}>`, to: config.mail.to, subject, html, text });
      return true;
    }
    if (config.mail.resendKey) {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.mail.resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: config.mail.from || 'Satış <onboarding@resend.dev>', to: [config.mail.to], subject, html, text }),
      });
      if (!r.ok) throw new Error(`resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return true;
    }
    logger.info({ subject }, 'mail not sent: no SMTP_USER/SMTP_PASS or RESEND_API_KEY');
    return false;
  } catch (err) {
    logger.warn({ err: errorInfo(err), subject }, 'mail not sent');
    return false;
  }
}
