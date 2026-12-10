/**
 * A user-influenced value (writer slug, blog id) made safe as ONE path
 * segment under ~/.eq-ce: anything outside [a-zA-Z0-9-] becomes "_", so
 * "../" or a separator can never climb out of, or across, a tenant's
 * directory. Empty input is refused rather than collapsing to "".
 */
export function pathSegment(value: string, what: string): string {
  const safe = value.trim().replace(/[^a-zA-Z0-9-]+/g, '_');
  if (!safe || /^_+$/.test(safe)) throw new Error(`${what} is empty or has no usable characters`);
  return safe;
}
