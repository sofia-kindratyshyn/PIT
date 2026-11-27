import { readFile } from "node:fs/promises";
import { address, networks, payments } from "bitcoinjs-lib";
import { ECPairFactory } from "ecpair";
import * as ecc from "tiny-secp256k1";
import { readJson } from "./files.js";

export const ECPair = ECPairFactory(ecc);
export { ecc };

// Signet використовує ті самі префікси адрес (tb1…) і WIF, що й Testnet.
// Мережу вузла RPC перевіряє requireSignet() з rpc.js.
export const network = networks.testnet;

export const SECRETS_FILE = "secrets/keys.json";
export const ADDRESSES_FILE = "results/2-addresses.json";

// Поріг dust для виходу P2WPKH за типової політики Bitcoin Core (dustrelayfee = 3 sat/vB).
export const DUST_P2WPKH_SATS = 294n;

export const hex = (bytes) => Buffer.from(bytes).toString("hex");

// У серіалізованій транзакції txid зберігається у зворотному порядку байтів.
export const txidFromHash = (hash) => Buffer.from(hash).reverse().toString("hex");

// Адреса -> scriptPubKey. Адреса mainnet або з помилкою контрольної суми дає виняток.
export function parseAddress(value, name = "адреса") {
  try {
    return { address: value, script: address.toOutputScript(value, network) };
  } catch {
    throw new Error(`${name} не є коректною адресою Signet (tb1…): ${value}`);
  }
}

export function addressFromScript(script) {
  try {
    return address.fromOutputScript(Buffer.from(script), network);
  } catch {
    return null;
  }
}

// Публічні дані A/B, створені на кроці 2.
export async function loadAddresses() {
  const saved = await readJson(ADDRESSES_FILE);
  if (saved.chain !== "signet" || saved.scriptType !== "p2wpkh") {
    throw new Error(`${ADDRESSES_FILE}: очікуються адреси P2WPKH у Signet`);
  }
  return saved.addresses;
}

// Мітка A/B за scriptPubKey або null, якщо вихід не належить нашим ключам.
export function labelForScript(addresses, scriptHex) {
  return addresses.find((item) => item.scriptPubKey === scriptHex)?.label ?? null;
}

// Пара ключів за міткою A або B з локального файла секретів.
export async function loadKey(label) {
  if (!["A", "B"].includes(label)) throw new Error(`--label має бути A або B: ${label}`);
  let saved;
  try {
    saved = JSON.parse(await readFile(SECRETS_FILE, "utf8"));
  } catch {
    throw new Error(`Не вдалося прочитати ${SECRETS_FILE}. Виконайте крок 2.`);
  }
  const keyPair = ECPair.fromWIF(saved.keys[label], network);
  const payment = payments.p2wpkh({ pubkey: keyPair.publicKey, network });
  return { label, keyPair, address: payment.address, script: payment.output };
}
