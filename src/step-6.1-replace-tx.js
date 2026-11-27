// Крок 6.1*. Заміна непідтвердженої транзакції з вищою комісією (RBF).
// Показує, як вузол розв'язує конфлікт двох транзакцій, що витрачають ті самі виходи.
import { Transaction } from "bitcoinjs-lib";
import { config } from "./config.js";
import { getArgs, parseFeeRate, run } from "./lib/args.js";
import { now, readJson, resultPath, shortId, toJson, writeJson } from "./lib/files.js";
import { observe, requireSignet, rpc } from "./lib/rpc.js";
import { estimateVsize, makePsbt, signAll } from "./lib/tx.js";
import { btcPerKvbToSatPerVb, btcToSats } from "./lib/units.js";
import { DUST_P2WPKH_SATS, hex, loadKey, txidFromHash } from "./lib/wallet.js";

const usage = "npm run step-6.1-replace-tx -- --signed <файл кроку 5> --label <A|B> --fee-rate <нова ставка sat/vB>";

// Дані витрачуваного виходу: сума і scriptPubKey.
// getrawtransaction працює і тоді, коли вихід уже витрачений.
async function previousOutput(txid, vout) {
  const previous = await rpc("getrawtransaction", [txid, 1]);
  const output = previous.vout[vout];
  return { txid, vout, value: btcToSats(output.value), script: Buffer.from(output.scriptPubKey.hex, "hex") };
}

// Підписує транзакцію і перевіряє її через testmempoolaccept без публікації.
async function signAndTest(inputs, outputs, keyPair, locktime) {
  const tx = signAll(makePsbt(inputs, outputs, { locktime }), keyPair);
  const rawHex = tx.toHex();
  const [verdict] = await rpc("testmempoolaccept", [[rawHex]]);
  return { txid: tx.getId(), rawHex, vsize: tx.virtualSize(), verdict };
}

run("6.1 (RBF)", async () => {
  const args = getArgs(usage, {
    signed: { required: true },
    label: { required: true },
    "fee-rate": { required: true },
  });
  const feeRate = parseFeeRate(args["fee-rate"], config.maxFeeRateSatVb);
  const key = await loadKey(args.label);
  const signed = await readJson(args.signed);
  const original = Transaction.fromHex(signed.rawHex);
  const originalTxid = original.getId();
  if (originalTxid !== signed.txid) throw new Error(`${args.signed}: rawHex не відповідає txid`);
  const tip = await requireSignet();

  // 1. Стан початкової транзакції: у мемпулі цього вузла чи вже в блоці.
  const originalEntry = await observe("getmempoolentry", [originalTxid]);

  // 2. Ті самі входи. Суми беремо з попередніх транзакцій.
  const inputs = [];
  for (const input of original.ins) {
    inputs.push(await previousOutput(txidFromHash(input.hash), input.index));
  }
  if (inputs.some((input) => !input.script.equals(Buffer.from(key.script)))) {
    throw new Error(`Ключ ${key.label} не відповідає входам транзакції`);
  }
  const totalInputSats = inputs.reduce((sum, input) => sum + input.value, 0n);
  const outputs = original.outs.map((output) => ({ script: Buffer.from(output.script), value: output.value }));
  const oldFeeSats = totalInputSats - outputs.reduce((sum, output) => sum + output.value, 0n);

  // 3. Конфлікт без підвищення комісії: ті самі входи й виходи, інший nLockTime.
  // Це інша транзакція (інший txid) з тією самою комісією. Очікується відмова.
  const sameFee = await signAndTest(inputs, outputs, key.keyPair, tip.height);

  // 4. Заміна з вищою ставкою: комісію збільшуємо за рахунок решти.
  // Правило Core: нова комісія >= старої + incrementalrelayfee × vsize нової транзакції.
  const mempool = await rpc("getmempoolinfo");
  const incrementalSatVb = btcPerKvbToSatPerVb(mempool.incrementalrelayfee);
  const vsize = estimateVsize(inputs, outputs);
  const newFeeSats = BigInt(Math.ceil(feeRate * vsize));
  const minFeeSats = oldFeeSats + BigInt(Math.ceil(incrementalSatVb * vsize));
  if (newFeeSats < minFeeSats) {
    throw new Error(`Нова комісія ${newFeeSats} sat < мінімальної для заміни ${minFeeSats} sat. Збільште --fee-rate`);
  }
  const change = outputs.find((output) => output.script.equals(Buffer.from(key.script)));
  if (!change) throw new Error("У транзакції немає виходу решти на адресу ключа");
  change.value -= newFeeSats - oldFeeSats;
  if (change.value < DUST_P2WPKH_SATS) throw new Error("Решта після підвищення комісії менша за поріг dust");
  const replacement = await signAndTest(inputs, outputs, key.keyPair, 0);

  // 5. Публікація заміни, якщо вузол її приймає.
  let broadcast = null;
  if (replacement.verdict.allowed) {
    broadcast = await observe("sendrawtransaction", [replacement.rawHex]);
  }
  const after = {
    original: await observe("getmempoolentry", [originalTxid]),
    replacement: await observe("getmempoolentry", [replacement.txid]),
  };

  const result = {
    createdAt: now(), step: "6.1-rbf", args, chain: "signet", tip,
    original: { txid: originalTxid, feeSats: oldFeeSats, mempoolBefore: originalEntry },
    sameFeeConflict: { ...sameFee, feeSats: oldFeeSats },
    replacement: {
      ...replacement, feeSats: newFeeSats, feeRateSatVb: feeRate,
      minFeeSats, incrementalSatVb, changeSats: change.value,
    },
    broadcast,
    mempoolAfter: after,
  };
  const file = await writeJson(resultPath(`6.1-replacement-${shortId(replacement.txid)}`), result);

  console.log(toJson({
    originalTxid,
    sameFeeConflict: { txid: sameFee.txid, allowed: sameFee.verdict.allowed, reason: sameFee.verdict["reject-reason"] ?? null },
    replacement: { txid: replacement.txid, allowed: replacement.verdict.allowed, reason: replacement.verdict["reject-reason"] ?? null, feeSats: newFeeSats },
    broadcast: broadcast?.error ?? broadcast?.result ?? null,
    originalInMempool: !after.original.error,
    replacementInMempool: !after.replacement.error,
  }));
  console.log(`Результат: ${file}`);
  console.log(`Висота (height) вершини під час заміни: ${tip.height}`);
  console.log(`Експлорер: ${config.explorerUrl}/tx/${originalTxid} (початкова) і ${config.explorerUrl}/tx/${replacement.txid} (заміна)`);
  if (broadcast?.result === replacement.txid) {
    console.log(`Далі стежте за новою транзакцією: npm run step-6.2-wait-confirmation -- --txid ${replacement.txid} --from-height ${tip.height}`);
  } else {
    console.log("Заміну не опубліковано: перегляньте reject-reason. Якщо початкова транзакція вже в блоці, її входи витрачені.");
  }
});
