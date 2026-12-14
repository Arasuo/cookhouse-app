import { CookhouseError, isCookhouseFilePath } from "@t3tools/contracts";

const credential =
  /(?:-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH)|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-|ant-)?|xox[baprs]-|AKIA|ASIA)[A-Za-z0-9_=-]{14,}|(?:\bBearer\s+|[a-z]+:\/\/[^/\s:@]+\x3a[^/\s@]+@)[\w+./=-]{6,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+|(?:password|passphrase|api[_ -]?key|api[_ -]?token|access[_ -]?token|client[_ -]?secret|private[_ -]?key|authorization|session[_ -]?cookie|secret[_ -]?key)["']?\s*[:=]\s*["']?[^\s"'<>]{5,}|[?&](?:token|sig|signature|key|password|auth|x-amz-signature|access_token)=[^&\s]{5,})/i;

export function requireSafe(text: string) {
  if (credential.test(text)) {
    throw new CookhouseError({
      message: "This looks like it includes a credential. Remove the secret before continuing.",
    });
  }
}

export function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CookhouseError({ message });
}

export function cleanText(value: string, limit: number) {
  requireSafe(value);
  const clean = value.trim();
  requireCondition(
    clean.length > 0 && clean.length <= limit,
    `Use between 1 and ${limit} characters.`,
  );
  return clean;
}

export function artifactPath(value: string) {
  const path = cleanText(value, 240).normalize("NFC");
  requireCondition(
    isCookhouseFilePath(path),
    "Use relative file names without hidden files, unsafe symbols or parent directories.",
  );
  return path;
}
