// Мережа та доступ до Bitcoin Core JSON-RPC.
// Аварійна альтернатива без ключа (до 5 запитів/хв, не підходить для кроку 6.2):
// https://bitcoin-signet.gateway.tatum.io
export const config = Object.freeze({
  rpcUrl: "https://bitcoin-signet-rpc.publicnode.com",
  expectedChain: "signet",
  explorerUrl: "https://mempool.space/signet",
  // Верхня межа ставки: на Signet для підтвердження достатньо 1–2 sat/vB.
  maxFeeRateSatVb: 50,
});
