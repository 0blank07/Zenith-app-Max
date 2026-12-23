import { randomInt } from 'node:crypto';

const UINT32_RANGE = 0x1_0000_0000;

export function createCryptoRandFloat() {
  return () => randomInt(0, UINT32_RANGE) / UINT32_RANGE;
}
