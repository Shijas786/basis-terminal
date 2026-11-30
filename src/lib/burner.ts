import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddress, getAccount } from '@solana/spl-token';

const RPC_URL = (import.meta as any).env?.VITE_SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const PROGRAM_ID = new PublicKey((import.meta as any).env?.VITE_PM_PROGRAM_ID || 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey((import.meta as any).env?.VITE_PM_USDC_MINT || '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const STORAGE_KEY = 'basis-terminal-burner-v1';

export const connection = new Connection(RPC_URL, 'confirmed');

export function loadOrCreateBurner(): Keypair {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  const kp = Keypair.generate();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

export function resetBurner() { localStorage.removeItem(STORAGE_KEY); }

function walletFor(kp: Keypair) {
  return {
    publicKey: kp.publicKey,
    signTransaction: async (tx: any) => { tx.partialSign(kp); return tx; },
    signAllTransactions: async (txs: any[]) => { txs.forEach((tx) => tx.partialSign(kp)); return txs; },
  };
}

async function clientFor(kp: Keypair) {
  const [{ AnchorProvider }, { PmAmmClient }] = await Promise.all([import('@anchor-lang/core'), import('@pm-amm/sdk')]);
  return PmAmmClient.fromProvider(new AnchorProvider(connection, walletFor(kp) as any, { commitment: 'confirmed' }), PROGRAM_ID, USDC_MINT);
}

async function ataBalance(mint: PublicKey, owner: PublicKey) {
  const ata = await getAssociatedTokenAddress(mint, owner);
  const info = await connection.getAccountInfo(ata);
  if (!info) return 0;
  const acc = await getAccount(connection, ata);
  return Number(acc.amount.toString()) / 1e6;
}

export async function getBalances(kp: Keypair) {
  let sol: number | null = null;
  let usdc: number | null = null;
  let error = '';
  try { sol = (await connection.getBalance(kp.publicKey)) / 1e9; } catch (e) { error = String((e as Error).message || e); }
  try { usdc = await ataBalance(USDC_MINT, kp.publicKey); } catch (e) { if (!error) error = String((e as Error).message || e); }
  return { sol, usdc, error };
}

type FundResult = { ok: true; signature: string; solSignature: string | null } | { ok: false; reason: string };

export async function fundBurner(kp: Keypair): Promise<FundResult> {
  const res = await fetch('/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: kp.publicKey.toBase58() }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, reason: body.error || `faucet ${res.status}` };
  if (!body.signature) return { ok: false, reason: body.error || body.reason || 'faucet returned no signature' };
  try { await connection.confirmTransaction(body.signature, 'confirmed'); } catch (e) { return { ok: false, reason: String((e as Error).message || e) }; }
  return { ok: true, signature: String(body.signature), solSignature: body.solSignature ? String(body.solSignature) : null };
}

export async function getPosition(kp: Keypair, market: string) {
  const client = await clientFor(kp);
  const acc = await client.fetchMarket(new PublicKey(market));
  if (!acc) return null;
  const [yes, no] = await Promise.all([ataBalance(acc.yesMint, kp.publicKey), ataBalance(acc.noMint, kp.publicKey)]);
  return { yes, no };
}

export async function swap(kp: Keypair, market: string, direction: string, amountAtomic: number, minOut: number) {
  const client = await clientFor(kp);
  return client.send.swap(new PublicKey(market), direction as any, amountAtomic, minOut);
}

export function shortKey(k: string) { return `${k.slice(0, 4)}…${k.slice(-4)}`; }
