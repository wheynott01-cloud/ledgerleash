// XLM amounts are handled in stroops (1 XLM = 10,000,000 stroops) as BigInt,
// so no payment decision ever depends on floating-point rounding.

export const STROOPS_PER_XLM = 10_000_000n;

/** Parse a decimal XLM string/number ("0.25") into stroops (BigInt). */
export function toStroops(xlm) {
  const s = String(xlm).trim();
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(s);
  if (!m) throw new Error(`invalid XLM amount: ${xlm}`);
  const frac = (m[2] ?? '').padEnd(7, '0');
  return BigInt(m[1]) * STROOPS_PER_XLM + BigInt(frac || '0');
}

/** Format stroops (BigInt) as a trimmed decimal XLM string ("0.25"). */
export function fromStroops(stroops) {
  const neg = stroops < 0n;
  const abs = neg ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const frac = String(abs % STROOPS_PER_XLM).padStart(7, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}
