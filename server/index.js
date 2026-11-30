import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Connection, PublicKey, Keypair, Transaction, SystemProgram } from '@solana/web3.js';
import { getAssociatedTokenAddress, getAccount } from '@solana/spl-token';
import { marketState, quoteSwap, minOutput } from './pm-helpers.js';

const require = createRequire(import.meta.url);
const { AnchorProvider } = require('@anchor-lang/core');
const { PmAmmClient, decodeName } = require('@pm-amm/sdk');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DATA_DIR = path.join(ROOT, 'server', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const RUNS_FILE = path.join(DATA_DIR, 'scout-runs.jsonl');

const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const PROGRAM_ID = new PublicKey(process.env.PM_AMM_PROGRAM_ID || 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey(process.env.PM_AMM_USDC_MINT || '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const FAUCET_URL = process.env.PM_AMM_FAUCET_URL || 'https://pm-amm-devnet.vercel.app/api/faucet';
const PORT = Number(process.env.PORT || 8787);
const PREFIX = process.env.MARKET_PREFIX || 'BASIS|';
const INTERVAL_MS = Number(process.env.SCOUT_INTERVAL_MS || 20000);
const TRADE_USDC = Number(process.env.SCOUT_TRADE_USDC || 10);
const EDGE_THRESHOLD = Number(process.env.EDGE_THRESHOLD || 0.04);
const EDGE_THRESHOLD_FRAC = EDGE_THRESHOLD > 1 ? EDGE_THRESHOLD / 10000 : EDGE_THRESHOLD;
const COOLDOWN_MS = Number(process.env.SCOUT_COOLDOWN_MS || 60000);
const SCOUT_ENABLED = process.env.SCOUT_ENABLED !== '0';
const KEYPAIR_PATH = process.env.SCOUT_KEYPAIR_PATH || path.join(os.homedir(), '.config', 'basis-terminal', 'scout.json');

const ASSETS = {
  SOL: { mint: 'So11111111111111111111111111111111111111112', vol: 0.85 },
  ETH: { mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', vol: 0.70 },
  BTC: { mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', vol: 0.50 },
};
const YEAR_SECS = 365 * 24 * 3600;

const connection = new Connection(RPC_URL, 'confirmed');
let scoutKeypair = null;
let scoutClient = null;
let scoutWallet = null;

const state = {
  startedAt: new Date().toISOString(),
  scout: { status: 'starting', wallet: null, error: null, lastTickAt: null, trades: 0, spentUsdc: 0, positions: {}, lastTradeAt: {}, estimatedValueUsdc: 0, estimatedPnlUsdc: 0 },
  markets: [],
  perps: {},
  lastError: null,
};

function loadScoutKeypair() {
  if (scoutKeypair) return scoutKeypair;
  if (process.env.SCOUT_SECRET_KEY) {
    const raw = process.env.SCOUT_SECRET_KEY.trim();
    const arr = raw.startsWith('[') ? JSON.parse(raw) : null;
    if (arr) scoutKeypair = Keypair.fromSecretKey(Uint8Array.from(arr));
  }
  if (!scoutKeypair && fs.existsSync(KEYPAIR_PATH)) {
    scoutKeypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, 'utf8'))));
  }
  if (scoutKeypair) {
    const wallet = {
      publicKey: scoutKeypair.publicKey,
      signTransaction: async (tx) => { tx.partialSign(scoutKeypair); return tx; },
      signAllTransactions: async (txs) => { txs.forEach((tx) => tx.partialSign(scoutKeypair)); return txs; },
    };
    scoutWallet = wallet;
    scoutClient = PmAmmClient.fromProvider(new AnchorProvider(connection, wallet, { commitment: 'confirmed' }), PROGRAM_ID, USDC_MINT);
    state.scout.wallet = scoutKeypair.publicKey.toBase58();
    state.scout.status = 'ready';
  } else {
    state.scout.status = 'no-key';
    state.scout.error = `set SCOUT_SECRET_KEY or create ${KEYPAIR_PATH}`;
  }
  return scoutKeypair;
}

const normCdf = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return sign * y;
}

function fairProbAbove(asset, spot, strike, expiryTs, now) {
  const t = Math.max((expiryTs - now) / YEAR_SECS, 1 / YEAR_SECS / 24);
  const vol = ASSETS[asset]?.vol ?? 0.7;
  const d = (Math.log(spot / strike) - 0.5 * vol * vol * t) / (vol * Math.sqrt(t));
  return Math.max(0.001, Math.min(0.999, normCdf(d)));
}

function parseBasisName(raw) {
  const name = decodeName(raw).trim();
  if (!name.startsWith(PREFIX)) return null;
  const [, asset, , strike, expiry] = name.split('|');
  if (!ASSETS[asset] || !strike || !expiry) return null;
  return { asset, strike: Number(strike), expiryTs: Number(expiry), title: name };
}

async function fetchPerps() {
  const out = {};
  await Promise.all(Object.entries(ASSETS).map(async ([asset, cfg]) => {
    try {
      const res = await fetch(`https://perps-api.jup.ag/v1/market-stats?mint=${cfg.mint}`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`jup ${res.status}`);
      const json = await res.json();
      out[asset] = { price: Number(json.price), change24h: Number(json.priceChange24H), volume: Number(json.volume) };
    } catch (e) {
      out[asset] = { price: state.perps[asset]?.price ?? null, error: String(e.message || e) };
    }
  }));
  return out;
}

async function fetchBasisMarkets() {
  const client = scoutClient || PmAmmClient.readOnly(connection, PROGRAM_ID, USDC_MINT);
  const all = await client.fetchAllMarkets(443);
  const now = Math.floor(Date.now() / 1000);
  const rows = [];
  for (const acc of all) {
    const meta = parseBasisName(acc.account.name);
    if (!meta) continue;
    const st = marketState(acc.account, now);
    const perp = state.perps[meta.asset]?.price;
    const fair = perp ? fairProbAbove(meta.asset, perp, meta.strike, meta.expiryTs, now) : null;
    let quoteYes = null, quoteNo = null;
    try { quoteYes = quoteSwap(acc.account, 'usdcToYes', TRADE_USDC * 1_000_000, now); } catch {}
    try { quoteNo = quoteSwap(acc.account, 'usdcToNo', TRADE_USDC * 1_000_000, now); } catch {}
    rows.push({
      publicKey: acc.publicKey.toBase58(),
      marketId: Number(acc.account.marketId.toString()),
      yesMint: acc.account.yesMint.toBase58(),
      noMint: acc.account.noMint.toBase58(),
      ...meta,
      endTs: Number(acc.account.endTs.toString()),
      secondsLeft: st.secondsLeft,
      resolved: st.resolved,
      winner: st.winner,
      yesPrice: st.price,
      noPrice: 1 - st.price,
      fairProb: fair,
      edge: fair == null ? null : fair - st.price,
      quoteYesOut: quoteYes?.out ?? null,
      quoteNoOut: quoteNo?.out ?? null,
      reserves: { x: st.x, y: st.y, lEff: st.lEff },
    });
  }
  return rows.sort((a, b) => a.expiryTs - b.expiryTs);
}

function appendRun(run) {
  fs.appendFileSync(RUNS_FILE, JSON.stringify(run) + '\n');
}
function readRuns(limit = 50) {
  if (!fs.existsSync(RUNS_FILE)) return [];
  const lines = fs.readFileSync(RUNS_FILE, 'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

async function tokenBalance(owner, mint) {
  try {
    const ata = await getAssociatedTokenAddress(mint, owner);
    const acc = await getAccount(connection, ata);
    return Number(acc.amount.toString()) / 1_000_000;
  } catch { return 0; }
}
async function scoutBalances() {
  if (!scoutKeypair) return null;
  const [sol, usdc] = await Promise.all([connection.getBalance(scoutKeypair.publicKey).then((n) => n / 1e9).catch(() => null), tokenBalance(scoutKeypair.publicKey, USDC_MINT)]);
  return { sol, usdc };
}

async function tokenBalancesFor(owner, markets) {
  const out = {};
  await Promise.all(markets.map(async (m) => {
    const [yes, no] = await Promise.all([tokenBalance(owner, new PublicKey(m.yesMint)), tokenBalance(owner, new PublicKey(m.noMint))]);
    if (yes || no) out[m.publicKey] = { yesTokens: yes, noTokens: no };
  }));
  return out;
}

async function scoutStats(markets) {
  if (!scoutKeypair) return { trades: 0, spentUsdc: 0, estimatedValueUsdc: 0, estimatedPnlUsdc: 0, positions: {} };
  const runs = readRuns(100).filter((r) => r.source !== 'manual');
  const spentUsdc = runs.reduce((s, r) => s + (Number(r.amountUsdc) || 0), 0);
  const positions = await tokenBalancesFor(scoutKeypair.publicKey, markets).catch(() => ({}));
  let value = 0;
  for (const [pk, p] of Object.entries(positions)) {
    const m = markets.find((x) => x.publicKey === pk);
    if (m && !m.resolved) value += (p.yesTokens ?? 0) * m.yesPrice + (p.noTokens ?? 0) * m.noPrice;
  }
  return { trades: runs.length, spentUsdc, estimatedValueUsdc: value, estimatedPnlUsdc: value - spentUsdc, positions };
}

async function dripSolToWallet(wallet, lamports = 20_000_000) {
  if (!scoutKeypair) return null;
  const to = new PublicKey(wallet);
  const [scoutLamports, burnerLamports] = await Promise.all([connection.getBalance(scoutKeypair.publicKey), connection.getBalance(to)]);
  if (burnerLamports >= lamports || scoutLamports < lamports * 8) return null;
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: scoutKeypair.publicKey, toPubkey: to, lamports }));
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  tx.recentBlockhash = blockhash;
  tx.feePayer = scoutKeypair.publicKey;
  tx.sign(scoutKeypair);
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
  return signature;
}

function estimatePositions(markets) {
  const pos = state.scout.positions;
  let value = 0;
  for (const [pk, p] of Object.entries(pos)) {
    const m = markets.find((x) => x.publicKey === pk);
    if (!m || m.resolved) continue;
    value += (p.yesTokens ?? 0) * m.yesPrice + (p.noTokens ?? 0) * m.noPrice;
  }
  state.scout.estimatedValueUsdc = value;
  state.scout.estimatedPnlUsdc = value - state.scout.spentUsdc;
}

async function scoutTick() {
  if (!SCOUT_ENABLED) return;
  loadScoutKeypair();
  if (!scoutClient) return;
  if (state.scoutTicking) return;
  state.scoutTicking = true;
  state.scout.status = 'running';
  try {
    state.perps = await fetchPerps();
    state.markets = await fetchBasisMarkets();
    estimatePositions(state.markets);
    const now = Date.now();
    for (const m of state.markets) {
      if (m.resolved || m.expired || m.fairProb == null) continue;
      if (now - (state.scout.lastTradeAt[m.publicKey] || 0) < COOLDOWN_MS) continue;
      const edge = m.fairProb - m.yesPrice;
      let direction = null;
      if (edge >= EDGE_THRESHOLD_FRAC) direction = 'usdcToYes';
      else if (edge <= -EDGE_THRESHOLD_FRAC) direction = 'usdcToNo';
      if (!direction) continue;
      const amountIn = TRADE_USDC * 1_000_000;
      const acc = await scoutClient.fetchMarket(new PublicKey(m.publicKey));
      if (!acc) continue;
      const quote = quoteSwap(acc, direction, amountIn, Math.floor(Date.now() / 1000));
      const sig = await scoutClient.send.swap(new PublicKey(m.publicKey), direction, amountIn, minOutput(quote, 150));
      const tokens = quote.out / 1_000_000;
      const p = state.scout.positions[m.publicKey] ||= { yesTokens: 0, noTokens: 0, costUsdc: 0 };
      if (direction === 'usdcToYes') p.yesTokens += tokens; else p.noTokens += tokens;
      p.costUsdc += TRADE_USDC;
      state.scout.trades += 1;
      state.scout.spentUsdc += TRADE_USDC;
      state.scout.lastTradeAt[m.publicKey] = now;
      const run = { at: new Date().toISOString(), source: 'scout', market: m.publicKey, asset: m.asset, strike: m.strike, expiryTs: m.expiryTs, direction, amountUsdc: TRADE_USDC, edge, fairProb: m.fairProb, yesPrice: m.yesPrice, perpPrice: state.perps[m.asset]?.price, quoteOut: quote.out, minOut: minOutput(quote, 150), signature: sig };
      appendRun(run);
      state.scout.lastRun = run;
      state.markets = await fetchBasisMarkets();
      estimatePositions(state.markets);
      break;
    }
    state.scout.lastTickAt = new Date().toISOString();
    state.scout.error = null;
  } catch (e) {
    state.scout.error = String(e?.message || e);
    state.scout.status = 'error';
  } finally {
    state.scoutTicking = false;
  }
}

const app = express();
app.use(express.json({ limit: '256kb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.get('/api/runs', (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50) || 50));
  res.json(readRuns(limit));
});

app.post('/api/manual-run', async (req, res) => {
  try {
    const b = req.body || {};
    const signature = String(b.signature || '');
    const market = String(b.market || '');
    const amountUsdc = Number(b.amountUsdc);
    if (!signature || !market || !Number.isFinite(amountUsdc) || amountUsdc <= 0) return res.status(400).json({ error: 'signature, market and positive amountUsdc required' });
    const status = await connection.getSignatureStatus(signature);
    if (!status.value || status.value.err) return res.status(400).json({ error: 'signature not confirmed' });
    const markets = state.markets.length ? state.markets : await fetchBasisMarkets();
    if (!markets.some((m) => m.publicKey === market)) return res.status(400).json({ error: 'unknown BASIS market' });
    appendRun({ ...b, amountUsdc, at: new Date().toISOString(), source: 'manual' });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

app.get('/api/proof', async (_req, res) => {
  try {
    if (!state.markets.length || Date.now() - new Date(state.scout.lastTickAt || 0).getTime() > INTERVAL_MS * 2) await scoutTick();
    const balances = await scoutBalances().catch(() => null);
    const stats = await scoutStats(state.markets).catch(() => null);
    const wallet = scoutKeypair?.publicKey.toBase58() || null;
    res.json({
      ok: true,
      time: new Date().toISOString(),
      cluster: 'devnet',
      program: { id: PROGRAM_ID.toBase58(), usdcMint: USDC_MINT.toBase58(), explorer: `https://solscan.io/account/${PROGRAM_ID.toBase58()}?cluster=devnet` },
      scout: { ...(wallet ? { wallet, explorer: `https://solscan.io/address/${wallet}?cluster=devnet` } : {}), status: state.scout.status, ...(stats || { trades: state.scout.trades, spentUsdc: state.scout.spentUsdc, estimatedValueUsdc: state.scout.estimatedValueUsdc, estimatedPnlUsdc: state.scout.estimatedPnlUsdc }), balances, lastTickAt: state.scout.lastTickAt, error: state.scout.error },
      markets: state.markets.map((m) => ({ publicKey: m.publicKey, explorer: `https://solscan.io/account/${m.publicKey}?cluster=devnet`, title: m.title, asset: m.asset, strike: m.strike, expiryTs: m.expiryTs, yesPrice: m.yesPrice, fairProb: m.fairProb, edge: m.edge, quoteYesOut: m.quoteYesOut, quoteNoOut: m.quoteNoOut })),
      runs: readRuns(50).map((r) => ({ ...r, explorer: `https://solscan.io/tx/${r.signature}?cluster=devnet` })),
    });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

app.post('/api/faucet', async (req, res) => {
  try {
    const wallet = String(req.body?.wallet || '');
    if (!wallet) return res.status(400).json({ error: 'wallet required' });
    const role = String(req.body?.role || 'player');
    const upstream = await fetch(FAUCET_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, role }), signal: AbortSignal.timeout(20000) });
    const body = await upstream.json().catch(() => ({}));
    if (role === 'player' && upstream.ok) {
      try { const solSignature = await dripSolToWallet(wallet); if (solSignature) body.solSignature = solSignature; } catch {}
    }
    res.status(upstream.status).json(body);
  } catch (e) { res.status(502).json({ error: String(e.message || e) }); }
});

app.get('/api/overview', async (_req, res) => {
  try {
    if (!state.markets.length || Date.now() - new Date(state.scout.lastTickAt || 0).getTime() > INTERVAL_MS * 2) await scoutTick();
    const balances = await scoutBalances().catch(() => null);
    const stats = await scoutStats(state.markets).catch(() => null);
    res.json({ config: { rpc: RPC_URL, programId: PROGRAM_ID.toBase58(), usdcMint: USDC_MINT.toBase58(), prefix: PREFIX, intervalMs: INTERVAL_MS, tradeUsdc: TRADE_USDC, edgeThreshold: EDGE_THRESHOLD_FRAC, edgeThresholdPct: EDGE_THRESHOLD_FRAC * 100 }, scout: { ...state.scout, balances, ...(stats || {}) }, perps: state.perps, markets: state.markets, runs: readRuns(12), lastError: state.lastError });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

app.post('/api/scout/tick', async (_req, res) => { await scoutTick(); res.json({ ok: true, scout: state.scout }); });

app.get('/api/quote', async (req, res) => {
  try {
    const market = String(req.query.market || '');
    const direction = String(req.query.direction || '');
    const amountUsdc = Number(req.query.amountUsdc);
    if (!market || !['usdcToYes', 'usdcToNo', 'yesToUsdc', 'noToUsdc', 'yesToNo', 'noToYes'].includes(direction)) return res.status(400).json({ error: 'bad quote request' });
    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0 || amountUsdc > 10000) return res.status(400).json({ error: 'amountUsdc must be 0 < x <= 10000' });
    const client = scoutClient || PmAmmClient.readOnly(connection, PROGRAM_ID, USDC_MINT);
    const acc = await client.fetchMarket(new PublicKey(market));
    if (!acc) return res.status(404).json({ error: 'market not found' });
    const amountIn = Math.round(amountUsdc * 1_000_000);
    const quote = quoteSwap(acc, direction, amountIn, Math.floor(Date.now() / 1000));
    res.json({ quote: { out: quote.out, fee: quote.fee, avgPrice: quote.avgPrice }, minOut: minOutput(quote, 150) });
  } catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST));
  app.get('*', (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
} else {
  app.get('/', (_req, res) => res.send('Build the frontend: npm run build'));
}

loadScoutKeypair();
scoutTick();
setInterval(scoutTick, INTERVAL_MS);
app.listen(PORT, () => console.log(`basis-terminal on http://localhost:${PORT}`));
