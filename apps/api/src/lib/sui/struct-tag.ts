import { normalizeStructTag } from "@mysten/sui/utils";

export function isValidStructTag(value: string): boolean {
  if (!/^0x[0-9a-fA-F]{1,64}::[A-Za-z_][A-Za-z0-9_]*::[A-Za-z_][A-Za-z0-9_]*(<.+>)?$/.test(value)) return false;
  try {
    normalizeStructTag(value);
    return true;
  } catch {
    return false;
  }
}
