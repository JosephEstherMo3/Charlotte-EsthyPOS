import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { HubConflictError, LocalHubStore } from "./store";
import type { OfflineCatalogSnapshot, PendingSaleRecord } from "@/lib/offline/db";

const PORT = Number(process.env.ESTHY_HUB_PORT ?? 4310);
const HOST = process.env.ESTHY_HUB_HOST ?? "0.0.0.0";
const DATA_DIR = process.env.ESTHY_HUB_DATA_DIR ?? path.join(process.cwd(), ".esthy-local-hub");
const PINNED_BUSINESS_ID = process.env.ESTHY_HUB_BUSINESS_ID?.trim().toLowerCase() || undefined;
const PREVIOUS_TOKEN = process.env.ESTHY_HUB_PREVIOUS_TOKEN?.trim() || undefined;

function loadOrCreatePairingToken(): string {
  if (process.env.ESTHY_HUB_TOKEN?.trim()) {
    return process.env.ESTHY_HUB_TOKEN.trim();
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tokenFile = path.join(DATA_DIR, ".hub-token");
  if (fs.existsSync(tokenFile)) {
    const existing = fs.readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 16) return existing;
  }
  const generated = crypto.randomBytes(24).toString("base64url");
  fs.writeFileSync(tokenFile, generated, { mode: 0o600 });
  return generated;
}

function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, origin?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Headers": "Content-Type, x-esthy-hub-token, x-esthy-terminal-id",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function readBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 10 * 1024 * 1024) {
      throw new Error("Payload too large");
    }
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

export function createHubServer(
  store: LocalHubStore,
  pairingToken: string,
  opts?: { allowedBusinessId?: string; previousToken?: string },
) {
  const startedAt = Date.now();
  const allowedBusinessId = opts?.allowedBusinessId?.toLowerCase();
  const prevToken = opts?.previousToken;

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {}, origin);
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const providedToken = String(req.headers["x-esthy-hub-token"] ?? "");
    const terminalId = String(req.headers["x-esthy-terminal-id"] ?? "").trim() || undefined;

    const authed =
      tokensMatch(providedToken, pairingToken) ||
      (prevToken ? tokensMatch(providedToken, prevToken) : false);
    if (!authed) {
      sendJson(res, 401, { error: "Invalid or missing x-esthy-hub-token" }, origin);
      return;
    }

    try {
      const queryBusinessId = (url.searchParams.get("businessId") ?? "").trim();
      const checkBusinessScope = (bizId: string) => {
        if (allowedBusinessId && bizId.toLowerCase() !== allowedBusinessId) {
          return false;
        }
        return true;
      };

      if (queryBusinessId && !checkBusinessScope(queryBusinessId)) {
        sendJson(res, 403, { error: "This Local Hub is bound to a different business" }, origin);
        return;
      }

      if (queryBusinessId && store.isTerminalRevoked(queryBusinessId, terminalId)) {
        sendJson(res, 401, { error: "This terminal has been revoked from the Local Hub" }, origin);
        return;
      }

      if (req.method === "GET" && url.pathname === "/health") {
        const stats = queryBusinessId ? store.getStats(queryBusinessId) : null;
        sendJson(
          res,
          200,
          {
            ok: true,
            mode: "stage2-lan-hub",
            uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
            stats,
          },
          origin,
        );
        return;
      }

      if (req.method === "GET" && url.pathname === "/catalog") {
        const catalog = store.getCatalog(queryBusinessId);
        if (!catalog) {
          sendJson(res, 404, { error: "No catalog cached on hub for this business yet" }, origin);
          return;
        }
        sendJson(res, 200, { catalog }, origin);
        return;
      }

      if (req.method === "POST" && url.pathname === "/catalog") {
        const snapshot = await readBody<OfflineCatalogSnapshot & { allowNegativeStock?: boolean }>(req);
        if (!snapshot?.businessId || !Array.isArray(snapshot.products)) {
          sendJson(res, 400, { error: "Invalid catalog snapshot" }, origin);
          return;
        }
        if (!checkBusinessScope(snapshot.businessId)) {
          sendJson(res, 403, { error: "This Local Hub is bound to a different business" }, origin);
          return;
        }
        if (store.isTerminalRevoked(snapshot.businessId, terminalId)) {
          sendJson(res, 401, { error: "This terminal has been revoked from the Local Hub" }, origin);
          return;
        }
        const saved = await store.saveCatalog(snapshot);
        sendJson(res, 200, { ok: true, ...saved }, origin);
        return;
      }

      if (req.method === "GET" && url.pathname === "/sales") {
        const cashierId = url.searchParams.get("cashierId") || undefined;
        const includeSynced = url.searchParams.get("includeSynced") === "1";
        const sales = store.listSales(queryBusinessId, { cashierId, includeSynced });
        sendJson(res, 200, { sales }, origin);
        return;
      }

      if (req.method === "POST" && url.pathname === "/sales") {
        const record = await readBody<PendingSaleRecord>(req);
        if (!record?.id || !record?.businessId || !record?.payload?.idempotencyKey) {
          sendJson(res, 400, { error: "Invalid sale record" }, origin);
          return;
        }
        if (!checkBusinessScope(record.businessId)) {
          sendJson(res, 403, { error: "This Local Hub is bound to a different business" }, origin);
          return;
        }
        if (store.isTerminalRevoked(record.businessId, terminalId)) {
          sendJson(res, 401, { error: "This terminal has been revoked from the Local Hub" }, origin);
          return;
        }
        const result = await store.enqueueSale(record, { terminalId });
        sendJson(res, result.duplicate ? 200 : 201, result, origin);
        return;
      }

      if (req.method === "POST" && url.pathname === "/sales/ack") {
        const body = await readBody<{ businessId: string; id: string; ok: boolean; error?: string }>(req);
        if (!body?.businessId || !body?.id) {
          sendJson(res, 400, { error: "Missing businessId or id" }, origin);
          return;
        }
        if (!checkBusinessScope(body.businessId)) {
          sendJson(res, 403, { error: "This Local Hub is bound to a different business" }, origin);
          return;
        }
        const updated = body.ok
          ? await store.ackSale(body.businessId, body.id)
          : await store.failSale(body.businessId, body.id, body.error || "Sync failed");
        sendJson(res, updated ? 200 : 404, { ok: updated }, origin);
        return;
      }

      if (req.method === "POST" && url.pathname === "/terminals/revoke") {
        const body = await readBody<{ businessId: string; terminalId: string }>(req);
        if (!body?.businessId || !body?.terminalId) {
          sendJson(res, 400, { error: "Missing businessId or terminalId" }, origin);
          return;
        }
        if (!checkBusinessScope(body.businessId)) {
          sendJson(res, 403, { error: "This Local Hub is bound to a different business" }, origin);
          return;
        }
        await store.revokeTerminal(body.businessId, body.terminalId);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      sendJson(res, 404, { error: "Not found" }, origin);
    } catch (err) {
      if (err instanceof HubConflictError) {
        sendJson(res, 409, { error: err.message }, origin);
        return;
      }
      const msg = err instanceof Error ? err.message : "Internal hub error";
      sendJson(res, msg === "Invalid businessId" ? 400 : 500, { error: msg }, origin);
    }
  });
}

if (require.main === module) {
  const store = new LocalHubStore(DATA_DIR);
  const token = loadOrCreatePairingToken();
  const server = createHubServer(store, token, {
    allowedBusinessId: PINNED_BUSINESS_ID,
    previousToken: PREVIOUS_TOKEN,
  });
  server.listen(PORT, HOST, () => {
    console.log(`[Esthy Sync Stage 2] Local In-Store Hub listening on http://${HOST}:${PORT}`);
    console.log(`[Esthy Sync Stage 2] Data directory: ${DATA_DIR}`);
    if (!process.env.ESTHY_HUB_TOKEN) {
      console.log(`[Esthy Sync Stage 2] Pairing token saved in ${path.join(DATA_DIR, ".hub-token")}`);
      console.log(`[Esthy Sync Stage 2] Initial pairing token: ${token}`);
    }
  });
}
