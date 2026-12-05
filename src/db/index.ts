import dns from "node:dns";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {}

// Ensure resilient DNS resolution when local Wi-Fi router DNS intermittently drops external cloud poolers
const fallbackResolver = new dns.Resolver();
try {
  fallbackResolver.setServers(["8.8.8.8", "1.1.1.1"]);
} catch {}

const originalLookup = dns.lookup.bind(dns);
// @ts-ignore
dns.lookup = function (hostname: string, options: any, callback: any) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  return originalLookup(hostname, options, (err: any, address: any, family: any) => {
    if (err && (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN")) {
      fallbackResolver.resolve4(hostname, (fallbackErr, addresses) => {
        if (!fallbackErr && addresses && addresses.length > 0) {
          if (options && options.all) {
            return callback(
              null,
              addresses.map((addr) => ({ address: addr, family: 4 }))
            );
          }
          return callback(null, addresses[0], 4);
        }
        return callback(err, address, family);
      });
      return;
    }
    return callback(err, address, family);
  });
};

const rawDatabaseUrl = process.env.DATABASE_URL;

if (!rawDatabaseUrl) {
  throw new Error("DATABASE_URL is required");
}

// Strip ?sslmode=... so pg does not force rejectUnauthorized: true on remote poolers
let databaseUrl = rawDatabaseUrl.replace(/[?&]sslmode=[^&]+/, "");

// On Vercel serverless, Supabase's session pooler (:5432, max 15 clients) is easily exhausted
// across concurrent lambdas; switch pooler.supabase.com:5432 to transaction mode (:6543).
if (process.env.VERCEL && /pooler\.supabase\.com:5432\b/.test(databaseUrl)) {
  databaseUrl = databaseUrl.replace(/pooler\.supabase\.com:5432\b/, "pooler.supabase.com:6543");
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

const isRemote =
  databaseUrl.includes("supabase.co") ||
  databaseUrl.includes("supabase.com") ||
  databaseUrl.includes("pooler.supabase.com") ||
  databaseUrl.includes("neon.tech") ||
  rawDatabaseUrl.includes("sslmode=require") ||
  process.env.NODE_ENV === "production";

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    max: process.env.VERCEL ? 2 : 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    allowExitOnIdle: true,
    ssl: isRemote ? { rejectUnauthorized: false } : undefined,
  });

globalForDb.__arenaNextJsPostgresqlPool = pool;

export const db = drizzle(pool, { schema });
