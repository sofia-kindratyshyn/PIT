// Крок 6.3. Незалежна перевірка підтвердженої транзакції: суми, комісія, стан входів і виходів.
import { config } from "./config.js";
import { getArgs, parseTxid, run } from "./lib/args.js";
import { now, resultPath, shortId, toJson, writeJson } from "./lib/files.js";
import { observe, requireSignet, rpc } from "./lib/rpc.js";
import { btcToSats } from "./lib/units.js";
import { labelForScript, loadAddresses } from "./lib/wallet.js";

const usage = "npm run step-6.3-check-transfer -- --txid <txid>";

// Текст з OP_RETURN: asm має вигляд "OP_RETURN <hex>".
const decodeOpReturn = (asm) => Buffer.from(asm.split(" ")[1] ?? "", "hex").toString("utf8");

run("6.3", async () => {
  const args = getArgs(usage, { txid: { required: true } });
  const txid = parseTxid(args.txid, "--txid");
  const addresses = await loadAddresses();
  const tipBefore = await requireSignet();

  // 1. getrawtransaction(txid, 1): транзакція має бути в блоці (confirmations ≥ 1).
  const tx = await rpc("getrawtransaction", [txid, 1]);
  if (!tx.blockhash || !(tx.confirmations >= 1)) {
    throw new Error("Транзакція ще не підтверджена: дочекайтеся блока (npm run step-6.2-wait-confirmation)");
  }
  // 2. getblockheader: confirmations ≥ 1 означає, що блок у активному ланцюзі, а не в загубленій гілці.
  const header = await rpc("getblockheader", [tx.blockhash]);
  if (!(header.confirmations >= 1)) throw new Error("Блок транзакції не належить активному ланцюгу");

  // 3. Входи: суму та власника беремо з попередньої транзакції (vin сам суми не містить).
  // gettxout для витраченого входу має повернути null і без мемпулу, і з ним.
  const inputs = [];
  for (const vin of tx.vin) {
    const previous = await rpc("getrawtransaction", [vin.txid, 1]);
    const spent = previous.vout[vin.vout];
    inputs.push({
      txid: vin.txid, vout: vin.vout, outpoint: `${vin.txid}:${vin.vout}`,
      valueSats: btcToSats(spent.value), scriptPubKey: spent.scriptPubKey.hex,
      owner: labelForScript(addresses, spent.scriptPubKey.hex),
      chainOnly: await observe("gettxout", [vin.txid, vin.vout, false]),
      withMempool: await observe("gettxout", [vin.txid, vin.vout, true]),
    });
  }
  for (const input of inputs) {
    input.expectedPattern = !input.chainOnly.error && !input.withMempool.error &&
      input.chainOnly.result === null && input.withMempool.result === null;
  }

  // 4. Виходи: роль (A/B, op_return або external) і стан. Непотрачений вихід — об'єкт UTXO.
  const outputs = [];
  for (const vout of tx.vout) {
    const { type, hex: script, asm } = vout.scriptPubKey;
    const item = {
      n: vout.n, outpoint: `${txid}:${vout.n}`, valueSats: btcToSats(vout.value), scriptPubKey: script,
      role: type === "nulldata" ? "op_return" : (labelForScript(addresses, script) ?? "external"),
    };
    if (type === "nulldata") {
      item.text = decodeOpReturn(asm);
    } else {
      item.chainOnly = await observe("gettxout", [txid, vout.n, false]);
      item.withMempool = await observe("gettxout", [txid, vout.n, true]);
      // Якщо вихід уже витрачений наступною транзакцією, це не помилка, але потрібен огляд.
      item.expectedPattern = !item.chainOnly.error && !item.withMempool.error &&
        item.chainOnly.result !== null && item.withMempool.result !== null;
    }
    outputs.push(item);
  }

  // 5. Суми: комісія = Σвходів − Σвиходів; ставка = комісія / vsize.
  const totalInputSats = inputs.reduce((sum, item) => sum + item.valueSats, 0n);
  const totalOutputSats = outputs.reduce((sum, item) => sum + item.valueSats, 0n);
  const feeSats = totalInputSats - totalOutputSats;
  const balanceCheck = totalInputSats === totalOutputSats + feeSats && feeSats >= 0n;
  if (!balanceCheck) throw new Error("Не виконується рівність: входи = виходи + комісія");
  const feeRateSatVb = Number(feeSats) / tx.vsize;

  // Очікувана зміна балансу за умови, що інших операцій не було.
  const sum = (items, label) => items.filter((i) => i.owner === label || i.role === label)
    .reduce((total, i) => total + i.valueSats, 0n);
  const delta = (label) => sum(outputs, label) - sum(inputs, label);
  const ownInputs = inputs.every((item) => item.owner);
  const expectedDeltas = {
    A: delta("A"), B: delta("B"),
    walletAB: sum(outputs, "A") + sum(outputs, "B") - sum(inputs, "A") - sum(inputs, "B"),
    note: "Припускаємо, що інших операцій немає. Комісія зменшує баланс лише якщо входи наші.",
  };

  const tipAfter = await requireSignet();
  const allExpected = inputs.every((item) => item.expectedPattern) &&
    outputs.filter((item) => item.role !== "op_return").every((item) => item.expectedPattern);
  const result = {
    step: "6.3", args, createdAt: now(), chain: "signet", txid,
    status: allExpected ? "checked" : "needs-review",
    explorerUrl: `${config.explorerUrl}/tx/${txid}`,
    block: { hash: tx.blockhash, confirmations: tx.confirmations, headerConfirmations: header.confirmations },
    vsize: tx.vsize, weight: tx.weight,
    inputs, outputs, totalInputSats, totalOutputSats, feeSats, feeRateSatVb, balanceCheck,
    ownInputs, expectedDeltas, tipBefore, tipAfter,
  };
  const file = await writeJson(resultPath(`6.3-transfer-check-${shortId(txid)}`), result);

  console.log(toJson(result));
  console.log(`Статус: ${result.status}. Комісія ${feeSats} sat (${feeRateSatVb.toFixed(2)} sat/vB), vsize ${tx.vsize}.`);
  if (!allExpected) console.log("needs-review: стан входів/виходів відрізняється від очікуваного (можливо, вихід уже витрачено). Перегляньте JSON.");
  console.log(`Результат збережено: ${file}`);
  console.log(`Експлорер: ${result.explorerUrl}`);
  console.log("Порівняйте суми з Electrum та експлорером. Намалюйте власну схему руху коштів: " +
    "txid:vout → входи → виходи, комісія — різниця між входами і виходами.");
});
