// Крок 2. Створення ключів A і B та їхніх адрес P2WPKH для Signet.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { payments } from "bitcoinjs-lib";
import { run } from "./lib/args.js";
import { now, toJson, writeJson } from "./lib/files.js";
import { ADDRESSES_FILE, ECPair, SECRETS_FILE, hex, network } from "./lib/wallet.js";

run("2", async () => {
  // Приватні ключі зберігаються лише локально; результат кроку містить тільки публічні дані.
  let saved;
  let created = false;
  try {
    saved = JSON.parse(await readFile(SECRETS_FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // Якщо адреси вже є, а ключів немає, нові ключі дали б інші адреси: зупиняємось.
    if (existsSync(ADDRESSES_FILE)) {
      throw new Error(`Є ${ADDRESSES_FILE}, але немає ${SECRETS_FILE}. Відновіть файл ключів`);
    }
    const makeKey = () => ECPair.makeRandom({
      network, compressed: true, rng: (size) => randomBytes(size),
    });
    saved = {
      chain: "signet", scriptType: "p2wpkh",
      keys: { A: makeKey().toWIF(), B: makeKey().toWIF() },
    };
    await mkdir("secrets", { recursive: true, mode: 0o700 });
    // Прапорець "wx": ніколи не перезаписуємо наявний файл ключів.
    await writeFile(SECRETS_FILE, toJson(saved) + "\n", { flag: "wx", mode: 0o600 });
    created = true;
  }
  if (saved.chain !== "signet" || saved.scriptType !== "p2wpkh") {
    throw new Error(`${SECRETS_FILE}: очікуються ключі P2WPKH у Signet`);
  }

  const addresses = ["A", "B"].map((label) => {
    const pair = ECPair.fromWIF(saved.keys[label], network);
    const payment = payments.p2wpkh({ pubkey: pair.publicKey, network });
    return {
      label, address: payment.address,
      publicKey: hex(pair.publicKey), scriptPubKey: hex(payment.output),
    };
  });
  if (addresses[0].address === addresses[1].address) throw new Error("Адреси A та B мають відрізнятися");

  const result = {
    step: "2", args: {}, createdAt: now(),
    chain: "signet", scriptType: "p2wpkh", addresses,
  };
  const file = await writeJson(ADDRESSES_FILE, result);

  console.log(created ? "Створено ключі A/B." : "Завантажено наявні ключі A/B.");
  console.log(toJson(result));
  console.log(`Публічні дані: ${file}. Приватні ключі залишаються у ${SECRETS_FILE} (не передавайте їх нікому).`);
  console.log(`Наступний крок: поповніть адресу A з крана (faucet), потім npm run step-3-inspect-utxo -- --txid <txid поповнення> --address ${addresses[0].address}`);
});
