import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { AnchorProvider } from '@anchor-lang/core';
import { PmAmmClient } from '@pm-amm/sdk';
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

export function getClient(kp: Keypair) {
  return PmAmmClient.fromProvider(new AnchorProvider(connection, walletFor(kp) as any, { commitment: 'confirmed' }), PROGRAM_ID, USDC_MINT);
}

export async function getBalances(kp: Keypair) {
  const [solLamports, ata] = await Promise.all([
    connection.getBalance(kp.publicKey),
    getAssociatedTokenAddress(USDC_MINT, kp.publicKey).catch(() => null),
  ]);
  let usdc = 0;
  if (ata) { try { usdc = Number((await getAccount(connection, ata)).amount.toString()) / 1e6; } catch {} }
  return { sol: solLamports / 1e9, usdc };
}

export async function fundBurner(kp: Keypair) {
  const res = await fetch('/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: kp.publicKey.toBase58() }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, reason: body.error || `faucet ${res.status}` };
  await connection.confirmTransaction(body.signature, 'confirmed');
  return { ok: true, signature: body.signature };
}

export function shortKey(k: string) { return `${k.slice(0, 4)}…${k.slice(-4)}`; }
