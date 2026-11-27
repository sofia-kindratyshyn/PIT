import { config } from "../config.js";

// Помилки JSON-RPC, які не зникнуть після повторного запиту.
const permanentCodes = [-32600, -32601, -32602];

// Один запит JSON-RPC: метод і параметри -> поле result або виняток.
export async function rpc(method, params = [], { timeoutMs = 30_000, signal } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(config.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: method, method, params }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });

  let body;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  // Bitcoin Core повертає помилку методу в полі error, часто разом з HTTP 500.
  if (body?.error) {
    const error = new Error(`RPC ${body.error.code}: ${body.error.message}`);
    error.code = body.error.code;
    error.retryable = !permanentCodes.includes(error.code);
    throw error;
  }
  if (!response.ok || !body || !Object.hasOwn(body, "result")) {
    const error = new Error(`HTTP ${response.status}: некоректна відповідь RPC`);
    error.retryable = response.status === 429 || response.status >= 500;
    const seconds = Number(response.headers.get("retry-after"));
    if (Number.isFinite(seconds)) error.retryAfterMs = seconds * 1000;
    throw error;
  }
  return body.result;
}

// Запит, результат або помилка якого зберігається у файлі результату.
export async function observe(method, params = []) {
  const startedAt = new Date().toISOString();
  try {
    const result = await rpc(method, params);
    return { method, params, startedAt, result };
  } catch (error) {
    return {
      method, params, startedAt,
      error: { code: error.code ?? null, message: error.message },
    };
  }
}

// Перевіряє, що вузол RPC працює в очікуваній мережі, і повертає вершину ланцюга.
export async function requireSignet() {
  const info = await rpc("getblockchaininfo");
  if (info.chain !== config.expectedChain) {
    throw new Error(`Очікувалася мережа ${config.expectedChain}, RPC повернув ${info.chain}`);
  }
  return { height: info.blocks, hash: info.bestblockhash, observedAt: new Date().toISOString() };
}
