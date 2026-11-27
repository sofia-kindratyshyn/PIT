# Лабораторна робота 7 «Блокчейн-мережа Bitcoin»

Матеріали до лабораторної роботи з дисципліни «Передові інформаційні технології».
Робота виконується в тестовій мережі Bitcoin Signet через публічний Bitcoin Core JSON-RPC.

Повна інструкція: [docs/bitcoin-lab.md](docs/bitcoin-lab.md).
Додаткове завдання: [docs/additional-task.md](docs/additional-task.md).

## Вимоги

- Node.js 22 LTS або новіший (рекомендовано 24 LTS);
- Electrum (режим Signet);
- доступ до Інтернету.

## Швидкий старт

1. Розпакуйте архів `pit-bitcoin-lab-<версія>.zip`, отриманий від викладача.
2. Відкрийте термінал у каталозі `pit-bitcoin-lab` і встановіть залежності:

   ```text
   npm ci
   ```

3. Перевірте доступ до мережі:

   ```text
   npm run step-1-check-rpc
   ```

4. Далі виконуйте кроки за інструкцією.

## Скрипти

| Крок | Команда | Призначення |
|---|---|---|
| 1 | `npm run step-1-check-rpc` | Перевірка RPC і мережі |
| 2 | `npm run step-2-create-addresses` | Ключі та адреси A/B |
| 3.2 | `npm run step-3-inspect-utxo -- --txid … --address …` | Виходи транзакції поповнення |
| 4 | `npm run step-4-build-psbt -- --input … --to … --amount … --change … --fee-rate … --op-return …` | Непідписана транзакція (PSBT) |
| 5 | `npm run step-5-sign-psbt -- --psbt … --label A` | Підписання |
| 6.1 | `npm run step-6.1-publish-tx -- --signed …` | Перевірка та публікація |
| 6.1* | `npm run step-6.1-replace-tx -- --signed … --label A --fee-rate …` | Заміна транзакції (RBF) |
| 6.2 | `npm run step-6.2-wait-confirmation -- --txid … --from-height …` | Очікування підтвердження |
| 6.3 | `npm run step-6.3-check-transfer -- --txid …` | Перевірка UTXO і сум |
| 6.4 | `npm run step-6.4-double-spend-check -- --input … --to … --label A` | Спроба повторного витрачання |

Скрипт без аргументів або з помилковими аргументами показує приклад запуску.

## Спільний код (`src/lib/`)

| Файл | Призначення |
|---|---|
| `rpc.js` | Функція `rpc(method, params)`: запит JSON-RPC, обробка помилок HTTP і RPC |
| `units.js` | Перетворення BTC ↔ sat, BTC/kvB → sat/vB |
| `wallet.js` | Мережа, ключі A/B, перетворення адреса ↔ `scriptPubKey` |
| `tx.js` | Оцінка vsize, побудова PSBT, підписання |
| `args.js` | Розбір і перевірка аргументів командного рядка |
| `files.js` | Запис результатів у JSON |

## Дані та безпека

- `secrets/keys.json` містить приватні ключі (WIF). Не передавайте цей файл і не додавайте його до звіту.
- `results/` містить результати запусків. Потрібні файли додайте до звіту.
- Ключі призначені лише для Signet. Не використовуйте їх у mainnet.
