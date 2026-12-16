import { Request } from 'express';
import { lookup } from 'geoip-country';
import { isIP } from 'net';

/**
 * Where a request comes from ("TR"), from its address and a table inside the server: no address
 * is sent to anyone, and none is kept. Null for one that is not known (a private network).
 */
export function countryOfRequest(req: Request): string | null {
  // Set by Cloudflare, in front of Render, whatever the sender writes there.
  const ip = (req.get('cf-connecting-ip') || req.get('x-forwarded-for')?.split(',')[0] || req.ip || '').trim().replace(/^::ffff:/, '');
  if (!isIP(ip)) return null;
  const code = lookup(ip)?.country;
  return code && /^[A-Z]{2}$/.test(code) ? code : null;
}

/** The phone's own region ("tr-TR" → "TR"): shown until an address says better. */
export function countryOfLocale(locale?: string): string | null {
  const m = /[-_]([A-Za-z]{2})$/.exec(locale ?? '');
  return m ? m[1].toUpperCase() : null;
}
