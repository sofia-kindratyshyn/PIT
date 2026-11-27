import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const now = () => new Date().toISOString();

// Скорочений txid для назв файлів: кілька транзакцій не перезаписують одна одну.
export const shortId = (txid) => txid.slice(0, 8);

export const resultPath = (name) => join("results", `${name}.json`);

export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`Файл ${path} не знайдено`);
    throw new Error(`Не вдалося прочитати ${path}: ${error.message}`);
  }
}

// null, якщо файла немає: використовується для продовження після перезапуску.
export async function readJsonIfExists(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// JSON з відступами; BigInt зберігається десятковим рядком.
export const toJson = (data) => JSON.stringify(data, (key, value) =>
  typeof value === "bigint" ? value.toString() : value, 2);

// Запис через тимчасовий файл: перерваний запис не пошкоджує попередній результат.
export async function writeJson(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const text = toJson(data) + "\n";
  await writeFile(`${path}.tmp`, text, "utf8");
  await rename(`${path}.tmp`, path);
  return path;
}
