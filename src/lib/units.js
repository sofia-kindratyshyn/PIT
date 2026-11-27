// 1 BTC = 100 000 000 sat. У транзакції суми зберігаються цілими sat.
export const SATS_PER_BTC = 100_000_000n;

// RPC повертає суми в BTC як число з 8 знаками після коми.
// Перетворюємо через рядок, щоб уникнути похибок дробової арифметики.
export function btcToSats(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 21_000_000) {
    throw new Error(`Некоректна сума BTC у відповіді RPC: ${value}`);
  }
  const [whole, fraction] = value.toFixed(8).split(".");
  return BigInt(whole) * SATS_PER_BTC + BigInt(fraction);
}

export function satsToBtc(sats) {
  const value = BigInt(sats);
  const fraction = (value % SATS_PER_BTC).toString().padStart(8, "0");
  return `${value / SATS_PER_BTC}.${fraction}`;
}

// estimatesmartfee і getmempoolinfo повертають ставки в BTC/kvB.
// 1 BTC/kvB = 100 000 000 sat / 1000 vB = 100 000 sat/vB.
export function btcPerKvbToSatPerVb(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`Некоректна ставка у відповіді RPC: ${value}`);
  }
  return Math.round(value * 100_000 * 1000) / 1000;
}
