import { Psbt, Transaction } from "bitcoinjs-lib";
import { ecc, hex, network } from "./wallet.js";

// Оцінка vsize до підписання. Для кожного P2WPKH-входу резервуємо witness
// з найбільшим можливим підписом (72 байти DER + 1 байт sighash) і публічним ключем (33 байти).
export function estimateVsize(inputs, outputs) {
  const model = new Transaction();
  model.version = 2;
  for (const input of inputs) {
    const index = model.addInput(Buffer.from(input.txid, "hex").reverse(), input.vout);
    model.setWitness(index, [new Uint8Array(73), new Uint8Array(33)]);
  }
  for (const output of outputs) model.addOutput(output.script, output.value);
  return model.virtualSize();
}

// txid відомий ще до підписання: для SegWit-входів підписи не входять до хешу txid.
export const unsignedTxid = (psbt) =>
  Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer()).getId();

// Підписує всі входи одним ключем, перевіряє підписи й повертає готову транзакцію.
export function signAll(psbt, keyPair) {
  for (let index = 0; index < psbt.inputCount; index++) {
    psbt.signInput(index, keyPair, [Transaction.SIGHASH_ALL]);
  }
  const valid = psbt.validateSignaturesOfAllInputs(
    (publicKey, messageHash, signature) => ecc.verify(messageHash, publicKey, signature),
  );
  if (!valid) throw new Error("Перевірка підписів не пройдена");
  psbt.finalizeAllInputs();
  return psbt.extractTransaction();
}

// Нова PSBT з витрачуваних виходів (txid, vout, value, script) та виходів (script, value).
export function makePsbt(inputs, outputs, { locktime = 0 } = {}) {
  const psbt = new Psbt({ network });
  psbt.setVersion(2);
  psbt.setLocktime(locktime);
  for (const input of inputs) {
    psbt.addInput({
      hash: input.txid,
      index: input.vout,
      witnessUtxo: { script: input.script, value: input.value },
    });
  }
  for (const output of outputs) psbt.addOutput({ script: output.script, value: output.value });
  return psbt;
}

// Короткий опис підписаної транзакції для збереження в JSON.
export function describeTx(tx) {
  return {
    txid: tx.getId(),
    size: tx.byteLength(),
    weight: tx.weight(),
    vsize: tx.virtualSize(),
    inputs: tx.ins.map((input) => ({
      txid: Buffer.from(input.hash).reverse().toString("hex"),
      vout: input.index,
      sequence: input.sequence,
      scriptSig: hex(input.script),
      witness: input.witness.map(hex),
    })),
    outputs: tx.outs.map((output, n) => ({
      n, valueSats: output.value, scriptPubKey: hex(output.script),
    })),
  };
}
