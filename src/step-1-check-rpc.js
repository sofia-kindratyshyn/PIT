// Крок 1. Перевірка доступу до Bitcoin Core JSON-RPC у мережі Signet.
import { config } from "./config.js";
import { run } from "./lib/args.js";
import { now, resultPath, toJson, writeJson } from "./lib/files.js";
import { requireSignet, rpc } from "./lib/rpc.js";

run("1", async () => {
  // 1. getblockchaininfo: назва мережі, висота та хеш вершини ланцюга.
  // requireSignet викликає його і перевіряє, що вузол працює в Signet.
  const tip = await requireSignet();
  const info = await rpc("getblockchaininfo");

  // 2. getblockhash(висота): хеш блока за висотою. Для вершини він має збігатися
  // з bestblockhash — так перевіряємо, що відповіді вузла узгоджені між собою.
  const blockHash = await rpc("getblockhash", [info.blocks]);
  if (blockHash !== info.bestblockhash) {
    throw new Error("Хеш останнього блока не збігається з bestblockhash (вершина змінилася, повторіть)");
  }

  const result = {
    step: "1",
    args: {},
    createdAt: now(),
    rpcUrl: config.rpcUrl,
    chain: info.chain,
    height: info.blocks,
    bestBlockHash: blockHash,
    initialBlockDownload: info.initialblockdownload,
    observedTip: tip,
  };
  const file = await writeJson(resultPath("1-rpc-check"), result);

  console.log(toJson(result));
  console.log(`Результат збережено: ${file}`);
  console.log("Наступний крок: npm run step-2-create-addresses");
});
