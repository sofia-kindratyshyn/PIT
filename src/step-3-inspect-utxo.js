// Крок 3.2. Пошук виходів транзакції на задану адресу і перевірка, чи вони ще не витрачені (UTXO).
import { getArgs, parseTxid, run } from "./lib/args.js";
import { now, resultPath, shortId, toJson, writeJson } from "./lib/files.js";
import { requireSignet, rpc } from "./lib/rpc.js";
import { btcToSats } from "./lib/units.js";
import { hex, labelForScript, loadAddresses, parseAddress } from "./lib/wallet.js";

const usage = "npm run step-3-inspect-utxo -- --txid <txid> --address <адреса tb1…>";

run("3.2", async () => {
  const args = getArgs(usage, { txid: { required: true }, address: { required: true } });
  const txid = parseTxid(args.txid, "--txid");
  const target = parseAddress(args.address, "--address");
  const targetScript = hex(target.script);
  const addresses = await loadAddresses();
  const ownLabel = labelForScript(addresses, targetScript);
  await requireSignet();

  // 1. getrawtransaction(txid, 1): транзакція в розібраному вигляді (verbose).
  // Для довільної підтвердженої транзакції вузол потребує індексу txindex (PublicNode його має).
  const transaction = await rpc("getrawtransaction", [txid, 1]);

  // 2. Шукаємо ВСІ виходи на нашу адресу за scriptPubKey. Зберігаємо справжній індекс n.
  const matches = transaction.vout.filter((output) => output.scriptPubKey.hex === targetScript);
  if (matches.length === 0) throw new Error(`У транзакції ${txid} немає виходів на ${target.address}`);

  // 3. gettxout(txid, n, true): повертає UTXO або null, якщо вихід витрачено / не існує.
  // include_mempool = true: вихід, який уже витрачає транзакція з мемпулу, теж вважається недоступним.
  const utxos = [];
  const unavailableOutpoints = [];
  for (const { n: vout } of matches) {
    const output = await rpc("gettxout", [txid, vout, true]);
    if (output === null) {
      unavailableOutpoints.push({ txid, vout });
      continue;
    }
    utxos.push({
      txid, vout,
      outpoint: `${txid}:${vout}`,
      valueSats: btcToSats(output.value),
      confirmations: output.confirmations,
      scriptType: output.scriptPubKey.type,
    });
  }

  const totalSats = utxos.reduce((sum, utxo) => sum + utxo.valueSats, 0n);
  const result = {
    step: "3.2", args, createdAt: now(), chain: "signet",
    address: target.address, ownLabel, fundingTxid: txid,
    fundingBlockHash: transaction.blockhash ?? null,
    matchingOutputCount: matches.length,
    utxos, unavailableOutpoints, totalSats,
  };
  const file = await writeJson(resultPath(`3.2-utxo-${shortId(txid)}`), result);

  console.log(toJson(result));
  console.log(`Результат збережено: ${file}`);
  if (utxos.length === 0) {
    console.log("Жоден вихід на цю адресу не доступний як UTXO: усі витрачені.");
    return;
  }
  if (utxos.some((utxo) => utxo.confirmations < 1)) {
    console.log("УВАГА: є непідтверджені виходи. Для кроку 4 потрібно щонайменше 1 підтвердження: зачекайте блок і повторіть.");
  }
  console.log("Outpoint для --input:");
  for (const utxo of utxos) console.log(`  ${utxo.outpoint}  (${utxo.valueSats} sat)`);
  const inputs = utxos.map((utxo) => `--input ${utxo.outpoint}`).join(" ");
  console.log(`Наступний крок: npm run step-4-build-psbt -- ${inputs} --to <адреса B> --amount <sat> ` +
    `--change ${addresses.find((item) => item.label === "A").address} --fee-rate <sat/vB> --op-return <група/номер>`);
});
