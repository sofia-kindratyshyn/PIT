// Крок 5. Підписання PSBT приватним ключем і перевірка підписаної транзакції.
import { Psbt } from "bitcoinjs-lib";
import { getArgs, run } from "./lib/args.js";
import { now, readJson, resultPath, shortId, toJson, writeJson } from "./lib/files.js";
import { describeTx, signAll, unsignedTxid } from "./lib/tx.js";
import { hex, loadKey, network } from "./lib/wallet.js";

const usage = "npm run step-5-sign-psbt -- --psbt <results/4-psbt-….json> --label <A|B>";

run("5", async () => {
  const args = getArgs(usage, { psbt: { required: true }, label: { required: true } });
  const plan = await readJson(args.psbt);
  if (plan.step !== "4" || plan.status !== "unsigned" || !plan.psbtBase64) {
    throw new Error(`${args.psbt} не є непідписаним PSBT з кроку 4`);
  }
  const key = await loadKey(args.label);
  const psbt = Psbt.fromBase64(plan.psbtBase64, { network });

  // 1. PSBT має відповідати файлу, а ключ — усім входам (підписуємо лише свої кошти).
  if (unsignedTxid(psbt) !== plan.txid) throw new Error("txid PSBT не збігається з txid у файлі");
  for (const input of psbt.data.inputs) {
    if (hex(input.witnessUtxo.script) !== hex(key.script)) {
      throw new Error("ключ не відповідає входам: спробуйте інший --label");
    }
  }
  const inputSats = psbt.data.inputs.reduce((sum, input) => sum + input.witnessUtxo.value, 0n);

  // 2. Підпис (SIGHASH_ALL) усіх входів, перевірка підписів і finalize.
  const tx = signAll(psbt, key.keyPair);
  const info = describeTx(tx);

  // 3. Комісія = Σ входів − Σ виходів. Має збігатися з тією, що обрана на кроці 4.
  const outputSats = tx.outs.reduce((sum, output) => sum + output.value, 0n);
  const feeSats = inputSats - outputSats;
  if (feeSats !== BigInt(plan.feeSats)) throw new Error(`Комісія ${feeSats} sat не збігається з файлом: ${plan.feeSats}`);

  // 4. Для SegWit-входів підписи не входять до txid, тому він не змінюється після підпису.
  if (tx.getId() !== plan.txid) throw new Error("txid змінився після підписання");
  if (info.vsize > plan.estimatedVsize) {
    throw new Error(`Реальний vsize ${info.vsize} більший за оцінений ${plan.estimatedVsize}: ставка буде нижчою за обрану`);
  }
  const actualFeeRate = Number(feeSats) / info.vsize;

  const result = {
    step: "5", args, createdAt: now(), chain: "signet", status: "signed",
    sourceFile: args.psbt,
    signerLabel: key.label,
    ...info,
    rawHex: tx.toHex(),
    totalInputSats: inputSats,
    totalOutputSats: outputSats,
    feeSats,
    feeRateSatVb: { target: plan.feeRateSatVb, actual: actualFeeRate },
    estimatedVsize: plan.estimatedVsize,
    signaturesValid: true,
  };
  const file = await writeJson(resultPath(`5-signed-${shortId(plan.txid)}`), result);

  const { rawHex, inputs, ...summary } = result;
  console.log(toJson(summary));
  console.log(`Ставка: задана ${plan.feeRateSatVb} sat/vB, фактична ${actualFeeRate.toFixed(2)} sat/vB`);
  console.log(`Підписану транзакцію збережено: ${file}`);
  console.log(`Наступний крок: npm run step-6.1-publish-tx -- --signed ${file}`);
});
