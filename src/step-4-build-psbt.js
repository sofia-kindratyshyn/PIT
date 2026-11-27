// Крок 4. Побудова непідписаної транзакції A -> B у форматі PSBT (BIP174).
import { Psbt, payments } from "bitcoinjs-lib";
import { config } from "./config.js";
import { getArgs, parseFeeRate, parseOutpoint, parseSats, run } from "./lib/args.js";
import { now, resultPath, shortId, toJson, writeJson } from "./lib/files.js";
import { requireSignet, rpc } from "./lib/rpc.js";
import { estimateVsize, unsignedTxid } from "./lib/tx.js";
import { btcPerKvbToSatPerVb, btcToSats } from "./lib/units.js";
import {
  DUST_P2WPKH_SATS, hex, labelForScript, loadAddresses, network, parseAddress,
} from "./lib/wallet.js";

const usage = "npm run step-4-build-psbt -- --input <txid:vout> [--input <txid:vout> …] " +
  "--to <адреса> --amount <sat> --change <адреса A> --fee-rate <sat/vB> --op-return <група/номер>";

run("4", async () => {
  const args = getArgs(usage, {
    input: { multiple: true, required: true },
    to: { required: true },
    amount: { required: true },
    change: { required: true },
    "fee-rate": { required: true },
    "op-return": { required: true },
  });
  const amountSats = parseSats(args.amount, "--amount");
  const feeRate = parseFeeRate(args["fee-rate"], config.maxFeeRateSatVb);
  const recipient = parseAddress(args.to, "--to");
  const change = parseAddress(args.change, "--change");
  const opReturnText = args["op-return"];
  if (!/^[^\s/]+\/\d{1,3}$/u.test(opReturnText) || Buffer.byteLength(opReturnText) > 40) {
    throw new Error(`--op-return має формат <група>/<номер у журналі>, наприклад КН-51/07: ${opReturnText}`);
  }

  const addresses = await loadAddresses();
  if (!labelForScript(addresses, hex(change.script))) {
    throw new Error("--change має бути вашою адресою з results/2-addresses.json");
  }
  await requireSignet();

  // 1. Входи: кожен outpoint перевіряємо через gettxout.
  // include_mempool = true: вихід, уже витрачений транзакцією в мемпулі, вважається недоступним.
  const inputs = [];
  for (const outpoint of args.input.map(parseOutpoint)) {
    const key = `${outpoint.txid}:${outpoint.vout}`;
    if (inputs.some((input) => `${input.txid}:${input.vout}` === key)) {
      throw new Error(`Outpoint ${key} задано двічі`);
    }
    const utxo = await rpc("gettxout", [outpoint.txid, outpoint.vout, true]);
    if (utxo === null) {
      throw new Error(`${key} не є UTXO: вихід не існує або вже витрачений`);
    }
    if (utxo.confirmations < 1) throw new Error(`${key} ще не підтверджений`);
    const owner = labelForScript(addresses, utxo.scriptPubKey.hex);
    if (!owner || utxo.scriptPubKey.type !== "witness_v0_keyhash") {
      throw new Error(`${key} не належить вашим адресам P2WPKH`);
    }
    inputs.push({
      ...outpoint, owner, value: btcToSats(utxo.value),
      script: Buffer.from(utxo.scriptPubKey.hex, "hex"), confirmations: utxo.confirmations,
    });
  }
  if (new Set(inputs.map((input) => input.owner)).size !== 1) {
    throw new Error("Усі входи мають належати одній адресі: їх підписуватиме один ключ");
  }
  const totalInputSats = inputs.reduce((sum, input) => sum + input.value, 0n);

  // 2. Виходи: переказ отримувачу, решта, дані OP_RETURN.
  // Суму решти обчислимо після оцінки комісії; для оцінки розміру вона не важлива.
  // OP_RETURN: текст --op-return у байтах UTF-8, скрипт "OP_RETURN <дані>", сума 0.
  // Масив outputs використовується і для оцінки розміру, і для PSBT.
  const opReturnData = Buffer.from(opReturnText, "utf8");
  const outputs = [
    { role: "recipient", script: recipient.script, value: amountSats },
    { role: "change", script: change.script, value: 0n },
    { role: "op_return", script: payments.embed({ data: [opReturnData] }).output, value: 0n },
  ];

  // 3. Комісія = ставка × оцінений vsize. Решта = входи − переказ − комісія.
  const estimate = await rpc("estimatesmartfee", [6, "conservative"]);
  const mempool = await rpc("getmempoolinfo");
  const mempoolMinSatVb = btcPerKvbToSatPerVb(mempool.mempoolminfee);
  if (feeRate < mempoolMinSatVb) {
    throw new Error(`Ставка ${feeRate} sat/vB нижча за mempoolminfee вузла (${mempoolMinSatVb} sat/vB)`);
  }
  const estimatedVsize = estimateVsize(inputs, outputs);
  const feeSats = BigInt(Math.ceil(feeRate * estimatedVsize));
  const changeSats = totalInputSats - amountSats - feeSats;
  if (changeSats < 0n) {
    throw new Error(`Недостатньо коштів: входи ${totalInputSats} sat < переказ ${amountSats} + комісія ${feeSats}`);
  }
  if (amountSats < DUST_P2WPKH_SATS || changeSats < DUST_P2WPKH_SATS) {
    throw new Error(`Переказ і решта мають бути не менші за ${DUST_P2WPKH_SATS} sat (поріг dust). Змініть --amount`);
  }
  outputs[1].value = changeSats;

  // 4. PSBT: витрачувані outpoint з даними попередніх виходів (witnessUtxo) і нові виходи.
  const psbt = new Psbt({ network });
  psbt.setVersion(2);
  psbt.setLocktime(0);
  for (const input of inputs) {
    psbt.addInput({
      hash: input.txid,
      index: input.vout,
      witnessUtxo: { script: input.script, value: input.value },
    });
  }
  for (const output of outputs) psbt.addOutput({ script: output.script, value: output.value });

  const totalOutputSats = outputs.reduce((sum, output) => sum + output.value, 0n);
  if (totalInputSats !== totalOutputSats + feeSats) {
    throw new Error("Не виконується рівність: входи = виходи + комісія");
  }

  const txid = unsignedTxid(psbt);
  const result = {
    createdAt: now(),
    step: "4",
    args,
    chain: "signet",
    status: "unsigned",
    txid,
    signerLabel: inputs[0].owner,
    inputs: inputs.map(({ script, ...input }) => ({ ...input, scriptPubKey: hex(script) })),
    outputs: outputs.map((output, n) => ({
      n, role: output.role, valueSats: output.value, scriptPubKey: hex(output.script),
    })),
    totalInputSats, totalOutputSats, feeSats, changeSats,
    feeRateSatVb: feeRate,
    estimatedVsize,
    feeContext: {
      estimatesmartfee: estimate,
      estimateSatVb: estimate.feerate === undefined ? null : btcPerKvbToSatPerVb(estimate.feerate),
      mempoolMinSatVb,
      minRelaySatVb: btcPerKvbToSatPerVb(mempool.minrelaytxfee),
    },
    psbtBase64: psbt.toBase64(),
  };
  const file = await writeJson(resultPath(`4-psbt-${shortId(txid)}`), result);

  const { psbtBase64, feeContext, ...summary } = result;
  console.log(toJson(summary));
  console.log(`Оцінка estimatesmartfee: ${result.feeContext.estimateSatVb ?? "немає"} sat/vB; ` +
    `обрана ставка: ${feeRate} sat/vB`);
  console.log(`PSBT збережено: ${file}`);
  console.log(`Наступний крок: npm run step-5-sign-psbt -- --psbt ${file} --label ${result.signerLabel}`);
});
