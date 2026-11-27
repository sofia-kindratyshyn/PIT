// Крок 6.1. Публікація підписаної транзакції в мережу Signet.
import { Transaction } from "bitcoinjs-lib";
import { config } from "./config.js";
import { getArgs, run } from "./lib/args.js";
import { now, readJson, readJsonIfExists, resultPath, shortId, toJson, writeJson } from "./lib/files.js";
import { observe, requireSignet, rpc } from "./lib/rpc.js";
import { btcToSats } from "./lib/units.js";

const usage = "npm run step-6.1-publish-tx -- --signed <results/5-signed-….json>";

run("6.1", async () => {
  const args = getArgs(usage, { signed: { required: true } });
  const signed = await readJson(args.signed);
  if (signed.step !== "5" || signed.status !== "signed" || !signed.rawHex) {
    throw new Error(`${args.signed} не є підписаною транзакцією з кроку 5`);
  }
  const txid = Transaction.fromHex(signed.rawHex).getId();
  if (txid !== signed.txid) throw new Error("rawHex не відповідає txid у файлі");
  const tip = await requireSignet();

  // Журнал публікації: зберігає початкову вершину і всі спроби надсилання.
  const file = resultPath(`6.1-publication-${shortId(txid)}`);
  const state = await readJsonIfExists(file) ?? {
    step: "6.1", args, createdAt: now(), chain: "signet", txid,
    sourceFile: args.signed, status: "prepared", observations: [],
  };
  const save = () => writeJson(file, { ...state, updatedAt: now() });

  if (!state.broadcast?.attemptedAt) {
    // 1. testmempoolaccept: пробна перевірка за правилами мемпулу без відправки.
    const [verdict] = await rpc("testmempoolaccept", [[signed.rawHex]]);
    if (!verdict.allowed) {
      throw new Error(`Транзакцію відхилено: ${verdict["reject-reason"] ?? verdict["package-error"]}`);
    }
    state.preflight = verdict;

    // 2. Вершину ланцюга фіксуємо ДО відправки: від цієї висоти крок 6.2 шукатиме блок.
    state.initialTip = tip;
    state.broadcast = { attemptedAt: now() };
    state.status = "broadcast-attempted";
    await save();

    // 3. sendrawtransaction: передає транзакцію вузлу, який розсилає її в мережу.
    // Результат може загубитися (обрив з'єднання), тому статус уточнює getmempoolentry.
    state.broadcast = { attemptedAt: state.broadcast.attemptedAt, ...await observe("sendrawtransaction", [signed.rawHex]) };
    state.status = state.broadcast.result === txid ? "broadcast-acknowledged" : "broadcast-result-uncertain";
  } else {
    // Повторне надсилання тієї самої підписаної транзакції безпечне: це не нове витрачання,
    // а ті самі байти з тим самим txid. Нода відповість txid або повідомить, що вже її знає.
    console.log("Публікацію вже виконували: повторно надсилаємо ту саму транзакцію.");
    state.rebroadcasts = [...(state.rebroadcasts ?? []), await observe("sendrawtransaction", [signed.rawHex])];
    if (state.rebroadcasts.at(-1).result === txid) state.status = "broadcast-acknowledged";
  }

  // 4. getmempoolentry: чи є транзакція в мемпулі вузла, її vsize, weight і комісія.
  const mempool = await observe("getmempoolentry", [txid]);
  const observation = { observedAt: now(), mempool, inputChecks: [] };
  if (mempool.result) {
    const entry = mempool.result;
    observation.mempoolChecks = {
      vsizeMatches: entry.vsize === signed.vsize,
      weightMatches: entry.weight === signed.weight,
      feeMatches: btcToSats(entry.fees.base) === BigInt(signed.feeSats),
    };
    // 5. gettxout для кожного входу: без мемпулу вихід ще існує (об'єкт),
    // з мемпулом — уже витрачений нашою транзакцією (null).
    for (const input of signed.inputs) {
      const chainOnly = await observe("gettxout", [input.txid, input.vout, false]);
      const withMempool = await observe("gettxout", [input.txid, input.vout, true]);
      observation.inputChecks.push({
        txid: input.txid, vout: input.vout, chainOnly, withMempool,
        expectedPattern: chainOnly.result != null && withMempool.result === null,
      });
    }
  }
  state.observations.push(observation);
  await save();

  console.log(toJson({ txid, status: state.status, initialTip: state.initialTip, broadcast: state.broadcast, observation }));
  console.log(`Журнал: ${file}`);
  if (state.status !== "broadcast-acknowledged") {
    console.error("Результат публікації невизначений: перевірте txid в експлорері та повторіть цю команду.");
    process.exitCode = 1;
  }
  console.log(`Висота (height) вершини перед публікацією: ${state.initialTip.height}`);
  console.log(`Експлорер: ${config.explorerUrl}/tx/${txid}`);
  console.log(`Наступний крок (6.1*), одразу, до підтвердження: npm run step-6.1-replace-tx -- --signed ${args.signed} --label ${signed.signerLabel ?? "<A|B>"} --fee-rate <вища ставка>`);
  console.log("Після заміни крок 6.2 виконуйте з txid заміни.");
});
