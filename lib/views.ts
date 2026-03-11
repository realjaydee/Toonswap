//app/lib/views.ts
import { SupraClient } from "supra-l1-sdk";

const RPC = process.env.NEXT_PUBLIC_RPC || "https://rpc-mainnet.supra.com";
const SERIES_OBJ = process.env.NEXT_PUBLIC_SERIES!; // 0x...::crypto_market::CryptoMarketSeries object ID
const PKG = process.env.NEXT_PUBLIC_PACKAGE!;       // 0x<your address / package>

let client: SupraClient | null = null;
async function getClient() {
  if (!client) client = await SupraClient.init(RPC);
  return client;
}

export async function viewRoundTimesWithBuffer(index: number, bufferSec = 6) {
  const c = await getClient();
  const [start, lock, close, safeAt] = await c.view({
    target: `${PKG}::crypto_market::round_times_with_buffer`,
    typeArguments: [],
    arguments: [SERIES_OBJ, BigInt(index), BigInt(bufferSec)],
  });
  return { start: Number(start), lock: Number(lock), close: Number(close), safeAt: Number(safeAt) };
}

export async function viewUserRoundStatus(index: number, user: string) {
  const c = await getClient();
  const [
    participated, resolved, tie, userWon, userLost, canClaim, alreadyClaimed, claimableRaw
  ] = await c.view({
    target: `${PKG}::crypto_market::user_round_status`,
    typeArguments: [],
    arguments: [SERIES_OBJ, BigInt(index), user],
  });
  return {
    participated: Boolean(participated),
    resolved: Boolean(resolved),
    tie: Boolean(tie),
    userWon: Boolean(userWon),
    userLost: Boolean(userLost),
    canClaim: Boolean(canClaim),
    alreadyClaimed: Boolean(alreadyClaimed),
    claimableRaw: BigInt(claimableRaw).toString(),
  };
}