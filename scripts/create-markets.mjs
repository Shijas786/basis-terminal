import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddress, getAccount } from '@solana/spl-token';

const require = createRequire(import.meta.url);
const { AnchorProvider } = require('@anchor-lang/core');
const { PmAmmClient } = require('@pm-amm/sdk');

const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const PROGRAM_ID = new PublicKey(process.env.PM_AMM_PROGRAM_ID || 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey(process.env.PM_AMM_USDC_MINT || '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const FAUCET_URL = process.env.PM_AMM_FAUCET_URL || 'https://pm-amm-devnet.vercel.app/api/faucet';
const KEYPAIR_PATH = process.env.SCOUT_KEYPAIR_PATH || path.join(os.homedir(), '.config', 'basis-terminal', 'scout.json');
const EXPIRY = Math.floor(Date.UTC(2026, 11, 5, 21, 0, 0) / 1000);
const MARKETS = [
  { asset: 'SOL', strike: 72 },
  { asset: 'ETH', strike: 1600 },
  { asset: 'BTC', strike: 59000 },
];

const connection = new Connection(RPC_URL, 'confirmed');
function loadOrCreateKeypair() {
  fs.mkdirSync(path.dirname(KEYPAIR_PATH), { recursive: true });
  if (fs.existsSync(KEYPAIR_PATH)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, 'utf8'))));
  const kp = Keypair.generate();
  fs.writeFileSync(KEYPAIR_PATH, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}
const kp = loadOrCreateKeypair();
const wallet = { publicKey: kp.publicKey, signTransaction: async (tx) => { tx.partialSign(kp); return tx; }, signAllTransactions: async (txs) => { txs.forEach((tx) => tx.partialSign(kp)); return txs; } };
const client = PmAmmClient.fromProvider(new AnchorProvider(connection, wallet, { commitment: 'confirmed' }), PROGRAM_ID, USDC_MINT);

async function usdcBalance() {
  try { const ata = await getAssociatedTokenAddress(USDC_MINT, kp.publicKey); return Number((await getAccount(connection, ata)).amount.toString()) / 1e6; } catch { return 0; }
}
async function ensureFunded() {
  const sol = await connection.getBalance(kp.publicKey) / 1e9;
  const usdc = await usdcBalance();
  if (sol >= 0.08 && usdc >= 350) return { sol, usdc, funded: false };
  const res = await fetch(FAUCET_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: kp.publicKey.toBase58(), role: 'builder' }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`faucet ${res.status}: ${body.error || JSON.stringify(body)}`);
  await connection.confirmTransaction(body.signature, 'confirmed');
  return { sol: await connection.getBalance(kp.publicKey) / 1e9, usdc: await usdcBalance(), funded: true, signature: body.signature };
}

const funded = await ensureFunded();
console.log('wallet', kp.publicKey.toBase58());
console.log('funded', funded);

const existing = await client.fetchAllMarkets(443);
const have = new Set(existing.map((x) => x.account.name).map((n) => Buffer.from(n).toString('utf8').replace(/\0+$/g, '')));
const durationSecs = Math.max(300, EXPIRY - Math.floor(Date.now() / 1000));
for (const m of MARKETS) {
  const name = `BASIS|${m.asset}|above|${m.strike}|${EXPIRY}`;
  if (have.has(name)) { console.log('exists', name); continue; }
  const sig = await client.send.createMarket({ name, durationSecs, initialPriceBps: 5000, depositUsdc: 80 });
  console.log('created', name, sig);
}

const after = await client.fetchAllMarkets(443);
for (const acc of after) {
  const name = Buffer.from(acc.account.name).toString('utf8').replace(/\0+$/g, '');
  if (name.startsWith('BASIS|')) console.log('market', name, acc.publicKey.toBase58());
}
