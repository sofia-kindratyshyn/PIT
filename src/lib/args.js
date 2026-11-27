import { parseArgs } from "node:util";

// Розбирає аргументи командного рядка. Помилка містить приклад запуску.
// options: { name: { type: "string", multiple?: true, required?: true } }
export function getArgs(usage, options = {}) {
  const spec = Object.fromEntries(Object.entries(options).map(([name, option]) =>
    [name, { type: option.type ?? "string", multiple: option.multiple ?? false }]));
  let values;
  try {
    ({ values } = parseArgs({ options: spec, strict: true, allowPositionals: false }));
  } catch (error) {
    throw new Error(`${error.message}\nЗапуск: ${usage}`);
  }
  const missing = Object.entries(options)
    .filter(([name, option]) => option.required && values[name] === undefined)
    .map(([name]) => `--${name}`);
  if (missing.length) {
    throw new Error(`Не задано ${missing.join(", ")}\nЗапуск: ${usage}`);
  }
  return values;
}

export function parseTxid(value, name = "txid") {
  if (!/^[0-9a-fA-F]{64}$/.test(value ?? "")) {
    throw new Error(`${name} має містити 64 шістнадцяткові символи (а не адресу tb1…): ${value}`);
  }
  return value.toLowerCase();
}

// Outpoint — посилання на вихід попередньої транзакції у форматі txid:vout.
export function parseOutpoint(value) {
  const match = /^([0-9a-fA-F]{64}):(\d{1,10})$/.exec(value ?? "");
  if (!match || Number(match[2]) > 0xffffffff) {
    throw new Error(`Outpoint має формат txid:vout, наприклад <64 hex>:1. Отримано: ${value}`);
  }
  return { txid: match[1].toLowerCase(), vout: Number(match[2]) };
}

export function parseSats(value, name) {
  if (!/^[1-9]\d*$/.test(value ?? "")) {
    throw new Error(`${name} — ціле додатне число sat, без крапки та пробілів: ${value}`);
  }
  return BigInt(value);
}

export function parseFeeRate(value, max) {
  const rate = Number(value);
  if (!/^\d+(\.\d+)?$/.test(value ?? "") || !(rate > 0) || rate > max) {
    throw new Error(`--fee-rate — ставка в sat/vB від 0 до ${max}: ${value}`);
  }
  return rate;
}

// Запуск основної функції скрипта з однаковим виводом помилки.
export async function run(step, main) {
  try {
    await main();
  } catch (error) {
    console.error(`Крок ${step} не виконано: ${error.message}`);
    process.exitCode = 1;
  }
}
