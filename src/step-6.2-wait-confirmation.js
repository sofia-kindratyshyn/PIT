// Крок 6.2. Очікування включення транзакції в блок: послідовне сканування блоків від заданої висоти.
import { setTimeout as delay } from "node:timers/promises";
import { config } from "./config.js";
import { getArgs, parseTxid, run } from "./lib/args.js";
import { now, readJsonIfExists, resultPath, shortId, writeJson } from "./lib/files.js";
import { requireSignet, rpc as rawRpc } from "./lib/rpc.js";

const usage = "npm run step-6.2-wait-confirmation -- --txid <txid> --from-height <висота> [--max-wait-min <хв, 120>]";
const POLL_MS = 25_000;
const BLOCKS_PER_PASS = 20;
const stop = new AbortController();
process.once("SIGINT", () => stop.abort());
process.once("SIGTERM", () => stop.abort());

// Запити йдуть послідовно з паузою 250 мс, щоб не перевантажувати публічний вузол.
async function rpc(method, params = []) {
  await delay(250, undefined, { signal: stop.signal });
  return rawRpc(method, params, { signal: stop.signal });
}

// Помилка, після якої спостереження безпечно повторити (ланцюг змінився під час перевірки).
function retryLater(message) {
  const error = new Error(message);
  error.retryable = true;
  return error;
}

run("6.2", async () => {
  const args = getArgs(usage, {
    txid: { required: true }, "from-height": { required: true }, "max-wait-min": {},
  });
  const txid = parseTxid(args.txid, "--txid");
  const fromHeight = Number(args["from-height"]);
  if (!/^\d+$/.test(args["from-height"]) || !Number.isSafeInteger(fromHeight)) {
    throw new Error(`--from-height — висота (height) блока, ціле число ≥ 0: ${args["from-height"]}`);
  }
  const maxWaitMin = Number(args["max-wait-min"] ?? 120);
  if (!(maxWaitMin > 0)) throw new Error(`--max-wait-min — додатне число хвилин: ${args["max-wait-min"]}`);

  const file = resultPath(`6.2-confirmation-${shortId(txid)}`);
  const tip0 = await requireSignet();
  let state = await readJsonIfExists(file);
  if (state && state.txid === txid) {
    console.log(`Знайдено збережений стан ${file}: продовжуємо з блока ${state.cursor.height}; --from-height ігноруємо.`);
    state.args = args;
    state.status = state.status === "delayed" ? "waiting" : state.status;
  } else {
    if (fromHeight > tip0.height) throw new Error(`--from-height ${fromHeight} більша за висоту (height) вершини ${tip0.height}`);
    // getblockhash: хеш блока на висоті from-height. Від нього рахуємо позицію скану
    // і надалі виявляємо реорганізацію (хеш на цій висоті зміниться).
    const hash = await rpc("getblockhash", [fromHeight]);
    state = {
      step: "6.2", args, createdAt: now(), chain: "signet", txid,
      cursor: { height: fromHeight, hash },
      status: "waiting", confirmation: null, previousConfirmations: [], events: [],
    };
  }
  const startedMs = Date.parse(state.createdAt);
  const runStartedMs = Date.now();
  const save = () => writeJson(file, { ...state, updatedAt: now() });
  const log = (type, data = {}) => {
    const event = { observedAt: now(), type, ...data };
    state.events.push(event);
    console.log(JSON.stringify(event));
  };

  // Якщо блок на збереженій позиції більше не в активному ланцюзі (реорганізація),
  // відступаємо назад через previousblockhash, доки хеш не збігатиметься з getblockhash.
  async function alignCursor(tip) {
    while (state.cursor.height > tip.height ||
      await rpc("getblockhash", [state.cursor.height]) !== state.cursor.hash) {
      const old = { ...state.cursor };
      if (old.height === 0) throw new Error("Не знайдено спільного блока навіть на висоті 0 (genesis)");
      const header = await rpc("getblockheader", [old.hash]);
      state.cursor = { height: old.height - 1, hash: header.previousblockhash };
      if (state.confirmation && state.confirmation.height > state.cursor.height) {
        log("confirmation-invalidated", { hash: state.confirmation.hash, height: state.confirmation.height });
        state.previousConfirmations.push(state.confirmation);
        state.confirmation = null;
      }
      state.status = "waiting";
      log("cursor-rewound", { from: old, to: state.cursor });
      await save();
    }
  }

  // Знайдений блок має лишатися в активному ланцюзі: рахуємо підтвердження від нього до вершини.
  async function confirmInActiveChain() {
    const found = state.confirmation;
    const info = await rpc("getblockchaininfo");
    if (info.blocks < found.height || await rpc("getblockhash", [found.height]) !== found.hash ||
        await rpc("getblockhash", [info.blocks]) !== info.bestblockhash) {
      throw retryLater("Ланцюг змінився під час перевірки; повторимо спостереження");
    }
    found.confirmations = info.blocks - found.height + 1;
    found.checkedAt = now();
    state.lastTip = { height: info.blocks, hash: info.bestblockhash };
    state.status = "confirmed";
    log("confirmed", { blockHash: found.hash, blockHeight: found.height, txIndex: found.txIndex,
      confirmations: found.confirmations, elapsedSeconds: found.elapsedSeconds });
    await save();
  }

  log("started", { rpcUrl: config.rpcUrl, cursor: state.cursor });
  await save();
  let failures = 0;
  while (!stop.signal.aborted) {
    let waitMs = POLL_MS;
    try {
      const info = await rpc("getblockchaininfo");
      if (info.chain !== config.expectedChain) throw new Error(`Очікувалася мережа ${config.expectedChain}, RPC повернув ${info.chain}`);
      const tip = { height: info.blocks, hash: info.bestblockhash };
      state.lastTip = tip;
      await alignCursor(tip);
      if (!state.confirmation) {
        // Сканування: getblock(hash, 1) повертає список txid блока. Блоки йдуть підряд без пропусків.
        const endHeight = Math.min(tip.height, state.cursor.height + BLOCKS_PER_PASS);
        while (state.cursor.height < endHeight && !stop.signal.aborted) {
          const height = state.cursor.height + 1;
          const hash = await rpc("getblockhash", [height]);
          const block = await rpc("getblock", [hash, 1]);
          if (block.previousblockhash !== state.cursor.hash) {
            throw retryLater("Блок не продовжує збережений ланцюг; позицію не просуваємо");
          }
          const txIndex = block.tx.indexOf(txid);
          state.cursor = { height, hash };
          log("block-scanned", { height, hash, txCount: block.tx.length, found: txIndex >= 0 });
          if (txIndex >= 0) {
            const observedAt = now();
            state.confirmation = { hash, height, txIndex, firstObservedAt: observedAt,
              elapsedSeconds: (Date.parse(observedAt) - startedMs) / 1000 };
            state.status = "inclusion-observed";
          }
          await save();
          if (state.confirmation) break;
        }
      }
      if (stop.signal.aborted) break;
      if (state.confirmation) {
        await confirmInActiveChain();
        break;
      }
      failures = 0;
      state.status = "waiting";
      log("waiting", { scannedThrough: state.cursor.height, tipHeight: tip.height });
      // М'який поріг: це не помилка, а сигнал студенту діяти далі.
      if (state.cursor.height >= tip.height && Date.now() - runStartedMs > maxWaitMin * 60_000) {
        state.status = "delayed";
        await save();
        const link = `${config.explorerUrl}/tx/${txid}`;
        console.log(`Транзакція не підтверджена за ${maxWaitMin} хв. Що робити:\n` +
          `  1. Перевірте txid в експлорері: ${link}\n` +
          "  2. Якщо мережа не знає транзакцію — повторно виконайте step-6.1-publish-tx з тим самим файлом\n" +
          "     або надішліть sendrawtransaction з тим самим rawHex.\n" +
          "  3. Якщо мережа знає транзакцію, але не включає її — замініть її з вищою ставкою (step-6.1-replace-tx).\n" +
          "  4. Зверніться до викладача.\n" +
          "Повторний запуск цієї команди продовжить очікування зі збереженої позиції.");
        process.exitCode = 2;
        return;
      }
      await save();
    } catch (error) {
      if (stop.signal.aborted) break;
      failures++;
      log("rpc-error", { message: error.message, code: error.code ?? null, consecutiveFailures: failures });
      await save();
      const transient = error.retryable ?? ["TypeError", "TimeoutError", "SyntaxError"].includes(error.name);
      if (!transient || failures >= 10) throw error;
      // Затримка росте вдвічі при кожній помилці; Retry-After від сервера має пріоритет.
      waitMs = Math.max(Math.min(POLL_MS * 2 ** (failures - 1), 120_000), error.retryAfterMs ?? 0);
    }
    console.log(`Наступна перевірка через ${Math.ceil(waitMs / 1000)} с. Ctrl+C — зупинити (прогрес збережено).`);
    try { await delay(waitMs, undefined, { signal: stop.signal }); }
    catch (error) { if (!stop.signal.aborted) throw error; }
  }
  if (stop.signal.aborted) {
    log("stopped", { cursor: state.cursor });
    await save();
    console.log(`Зупинено. Продовжити: ця сама команда. Стан: ${file}`);
    return;
  }
  const found = state.confirmation;
  console.log(`Підтверджено: блок ${found.hash} (висота, height: ${found.height}), позиція в блоці ${found.txIndex}, ` +
    `підтверджень ${found.confirmations}, очікування ${found.elapsedSeconds} с.`);
  console.log(`Стан: ${file}`);
  console.log(`Наступний крок: npm run step-6.3-check-transfer -- --txid ${txid}`);
});
