import "server-only";

/**
 * Strips C0/C1 control characters, zero-width/format characters,
 * soft hyphens, and bidirectional override controls (Trojan Source).
 */
export function stripUnsafeUnicode(raw: string): string {
  return raw.replace(
    /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,
    ""
  );
}

/**
 * Normalizes human-facing display text (e.g. student name) using NFC,
 * removing invisible/bidi characters and collapsing excess whitespace.
 */
export function normalizeDisplayText(raw: string): string {
  return stripUnsafeUnicode(raw.normalize("NFC")).replace(/\s+/g, " ").trim();
}

/**
 * Canonicalizes identifiers (reg_no, recoveryKey, admin username, subjectCode)
 * using NFKC compatibility decomposition, removing invisible/bidi chars, and
 * neutralizing locale-specific case-folding edge cases (Turkish İ/ı).
 */
export function canonicalizeIdentifier(raw: string): string {
  return stripUnsafeUnicode(raw.normalize("NFKC"))
    .replace(/\u0130/g, "I")
    .replace(/\u0131/g, "i")
    .trim();
}

/**
 * Produces a deterministic lowercase form aligned with PostgreSQL lower(btrim(...)).
 */
export function canonicalFoldLower(raw: string): string {
  return canonicalizeIdentifier(raw).toLowerCase();
}

/**
 * Escapes PostgreSQL LIKE/ILIKE wildcard metacharacters (\, %, _).
 */
export function escapeLikeExact(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
