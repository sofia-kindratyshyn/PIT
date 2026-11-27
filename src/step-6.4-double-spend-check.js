// Крок 6.4. Спроба повторно витратити вже витрачений вихід (double spending).
// Транзакція лише перевіряється через testmempoolaccept і НЕ публікується.
import { config } from "./config.js";
import { getArgs, parseFeeRate, parseOutpoint, run } from "./lib/args.js";
import { now, resultPath, shortId, toJson, writeJson } from "./lib/files.js";
import { observe, requireSignet, rpc } from "./lib/rpc.js";
import { estimateVsize, makePsbt, signAll } from "./lib/tx.js";
import { btcToSats } from "./lib/units.js";
import { DUST_P2WPKH_SATS, loadKey, parseAddress } from "./lib/wallet.js";

const usage = "npm run step-6.4-double-spend-check -- --input <витрачений txid:vout> --to <адреса> " +
  "--label <A|B> [--fee-rate <sat/vB>, типово 1]";

run("6.4", async () => {
  const args = getArgs(usage, {
    input: { required: true },
    to: { required: true },
    label: { required: true },
    "fee-rate": {},
  });
  const outpoint = parseOutpoint(args.input);
  const recipient = parseAddress(args.to, "--to");
  const feeRate = parseFeeRate(args["fee-rate"] ?? "1", config.maxFeeRateSatVb);
  const key = await loadKey(args.label);
  await requireSignet();

  // 1. Дані виходу з транзакції, яка його створила. getrawtransaction повертає їх
  // незалежно від того, витрачено вихід чи ні.
  const source = await rpc("getrawtransaction", [outpoint.txid, 1]);
  const output = source.vout[outpoint.vout];
  if (!output) throw new Error(`У транзакції ${outpoint.txid} немає виходу ${outpoint.vout}`);
  const input = {
    ...outpoint, value: btcToSats(output.value), script: Buffer.from(output.scriptPubKey.hex, "hex"),
  };
  if (!input.script.equals(Buffer.from(key.script))) {
    throw new Error(`Вихід ${args.input} не належить адресі ключа ${key.label}`);
  }

  // 2. Чи є вихід у наборі UTXO: false — лише блоки, true — з урахуванням мемпулу.
  const utxoChain = await observe("gettxout", [outpoint.txid, outpoint.vout, false]);
  const utxoMempool = await observe("gettxout", [outpoint.txid, outpoint.vout, true]);

  // 3. Нова транзакція з тим самим входом: один вихід на --to, комісія за ставкою.
  const outputs = [{ script: recipient.script, value: 0n }];
  const feeSats = BigInt(Math.ceil(feeRate * estimateVsize([input], outputs)));
  outputs[0].value = input.value - feeSats;
  if (outputs[0].value < DUST_P2WPKH_SATS) throw new Error("Сума виходу менша за поріг dust");
  const tx = signAll(makePsbt([input], outputs), key.keyPair);

  // 4. Лише перевірка прийнятності. sendrawtransaction тут не викликається.
  const [verdict] = await rpc("testmempoolaccept", [[tx.toHex()]]);

  const result = {
    createdAt: now(), step: "6.4", args, chain: "signet",
    outpoint: args.input, valueSats: input.value,
    utxoChain, utxoMempool,
    conflictingTx: { txid: tx.getId(), rawHex: tx.toHex(), vsize: tx.virtualSize(), feeSats },
    testmempoolaccept: verdict,
    broadcast: "не виконувалася",
  };
  const file = await writeJson(
    resultPath(`6.4-double-spend-${shortId(outpoint.txid)}-${outpoint.vout}`), result);

  console.log(toJson({
    outpoint: args.input,
    inUtxoSet: { chainOnly: utxoChain.result !== null, withMempool: utxoMempool.result !== null },
    conflictingTxid: tx.getId(),
    allowed: verdict.allowed,
    rejectReason: verdict["reject-reason"] ?? null,
  }));
  console.log(`Результат: ${file}`);
  if (verdict.allowed) {
    console.log("Увага: вузол прийняв би цю транзакцію — вихід ще не витрачено. " +
      "Оберіть outpoint, який витратила ваша підтверджена транзакція з кроку 6.");
    process.exitCode = 1;
  } else {
    console.log("Вузол відхилив повторне витрачання. Поясніть reject-reason у звіті.");
  }
});
