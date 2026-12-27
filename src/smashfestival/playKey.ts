/** The first key that really is a service account's JSON. A value that is not (a file name pasted in its place, say)
 *  is passed over and named in `skipped`, and the next one is used. Nothing of a key itself is returned in `skipped`. */
export function pickServiceAccountKey(candidates: [string, string | undefined | null][]): { key: string | null; skipped: string[] } {
  const skipped: string[] = [];
  for (const [name, raw] of candidates) {
    if (!raw || !raw.trim()) continue;
    try {
      const parsed = JSON.parse(raw) as { client_email?: unknown; private_key?: unknown } | null;
      if (parsed && typeof parsed.client_email === 'string' && typeof parsed.private_key === 'string') return { key: raw, skipped };
    } catch {
      // not JSON: skipped below
    }
    skipped.push(name);
  }
  return { key: null, skipped };
}
