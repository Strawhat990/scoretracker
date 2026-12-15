import "server-only";

const UNSAFE_UNICODE_COMMON_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF\u{E0000}-\u{E007F}]/gu;

/**
 * Strips C0/C1 control characters, zero-width/format characters,
 * soft hyphens, variation selectors, tag chars, and bidi override controls.
 */
export function stripUnsafeUnicode(raw: string): string {
  return raw
    .replace(UNSAFE_UNICODE_COMMON_RE, "")
    .replace(/[\r\n\t]/g, "");
}

/**
 * Strips unsafe control/invisible/bidi characters while preserving intentional
 * Unix newlines (`\n`) for multi-line support messages and admin notes.
 */
export function stripUnsafeMultilineUnicode(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE_UNICODE_COMMON_RE, "")
    .replace(/\t/g, " ");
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
