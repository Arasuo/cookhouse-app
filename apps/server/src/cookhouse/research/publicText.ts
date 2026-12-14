import { requireSafe } from "../safety.ts";

// Also catch short credentials, signed links and field names encoded in URL parameters.
const SENSITIVE =
  /(?:\b(?:token|secret|cookie|authorization|password|passphrase|(?:access|refresh|api|id|auth)[_-]?token|(?:private|api|secret)[_-]?key|client[_-]?secret)["']?\s*[:=]|[?&](?:key|auth|sig|signature|credential|(?:x-amz|x-goog)-(?:credential|signature|security-token))=|https?:\/\/[^/\s?#]+@)/i;

export const isPublicText = (value: string) => {
  try {
    requireSafe(value);
    if (SENSITIVE.test(value)) return false;
    if (value.includes("%")) {
      const decoded = value.replace(/%([0-9a-f]{2})/gi, (_, byte: string) =>
        String.fromCharCode(Number.parseInt(byte, 16)),
      );
      requireSafe(decoded);
      if (SENSITIVE.test(decoded)) return false;
    }
    return true;
  } catch {
    return false;
  }
};
