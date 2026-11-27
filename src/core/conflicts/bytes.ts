/** Files are sniffed for NUL bytes in their first stretch: text files have none. Git uses the same rule. */
const SNIFF_LENGTH = 8_000;

/** True when the bytes look like a file that is not text (a NUL byte in the first 8000 bytes). */
export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, SNIFF_LENGTH).includes(0);
}

/** The bytes as text (a byte order mark stays in the text, so saving the text gives the file back), or null when they are not valid UTF-8. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}
