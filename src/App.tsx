import { useEffect, useMemo, useState } from 'react';
import { PublicKey } from '@solana/web3.js';
import type { Keypair } from '@solana/web3.js';
import { getBalances, getClient, loadOrCreateBurner, fundBurner, shortKey } from './lib/burner';

type Market = {
  publicKey: string; asset: string; strike: number; expiryTs: number; endTs: number; title: string;
  secondsLeft: number; resolved: boolean; winner: string | null; yesPrice: number; noPrice: number;
  fairProb: number | null; edge: number | null; quoteYesOut: number | null; quoteNoOut: number | null;
};
type Run = { at: string; market: string; asset: string; strike: number; direction: string; amountUsdc: number; edge: number; fairProb: number; yesPrice: number; perpPrice: number; signature: string };
type Overview = {
  config: { programId: string; usdcMint: string; rpc: string; tradeUsdc: number; edgeThreshold: number };
  scout: { status: string; wallet: string | null; error: string | null; lastTickAt: string | null; trades: number; spentUsdc: number; estimatedValueUsdc: number; estimatedPnlUsdc: number; balances?: { sol: number; usdc: number } };
  perps: Record<string, { price: number | null; change24h?: number; volume?: number; error?: string }>;
  markets: Market[];
  runs: Run[];
};

const pct = (n: number | null | undefined, digits = 1) => n == null ? '—' : `${(n * 100).toFixed(digits)}%`;
const usd = (n: number | null | undefined) => n == null ? '—' : `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const timeLeft = (s: number) => {
  if (s <= 0) return 'expired';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const marketQuestion = (m: Market) => `Will ${m.asset} be above $${m.strike.toLocaleString()} by ${new Date(m.expiryTs * 1000).toUTCString().slice(5, 16)} UTC?`;

export default function App() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [kp, setKp] = useState<Keypair | null>(null);
  const [balances, setBalances] = useState({ sol: 0, usdc: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [amount, setAmount] = useState('10');
  const [side, setSide] = useState<'yes' | 'no'>('yes');
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');

  const refreshBalances = async (key = kp) => { if (key) setBalances(await getBalances(key)); };
  const load = async () => {
    try { const r = await fetch('/api/overview'); const j = await r.json(); if (j.error) throw new Error(j.error); setOverview(j); setError(''); } catch (e) { setError(String((e as Error).message || e)); }
  };

  useEffect(() => { const k = loadOrCreateBurner(); setKp(k); refreshBalances(k); }, []);
  useEffect(() => { load(); const id = setInterval(load, 5000); return () => clearInterval(id); }, []);

  const market = useMemo(() => overview?.markets.find((m) => m.publicKey === selected) || overview?.markets[0] || null, [overview, selected]);

  async function fund() {
    if (!kp) return; setBusy('funding'); setToast('');
    const r = await fundBurner(kp); setBusy('');
    if (!r.ok) { setToast(`Faucet: ${r.reason}`); return; }
    await refreshBalances(kp); setToast(`Funded · ${shortKey(String(r.signature))}`); load();
  }

  async function trade() {
    if (!kp || !market || !amount) return;
    setBusy('quote'); setToast('');
    try {
      const direction = side === 'yes' ? 'usdcToYes' : 'usdcToNo';
      const q = await fetch(`/api/quote?market=${market.publicKey}&direction=${direction}&amountUsdc=${encodeURIComponent(amount)}`);
      const qj = await q.json(); if (qj.error) throw new Error(qj.error);
      setBusy('signing');
      const client = getClient(kp);
      const sig = await client.send.swap(new PublicKey(market.publicKey), direction, Math.round(Number(amount) * 1_000_000), qj.minOut);
      setToast(`Trade sent · ${shortKey(sig)}`);
      await refreshBalances(kp); load();
    } catch (e) { setToast(`Trade failed: ${(e as Error).message || e}`); }
    setBusy('');
  }

  const scout = overview?.scout;
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="logo">◈</span> Basis Terminal <span className="devnet">Solana devnet · pm-AMM</span></div>
        <div className="walletbox">
          {kp ? <><code>{shortKey(kp.publicKey.toBase58())}</code><span>{balances.usdc.toFixed(2)} mUSDC · {balances.sol.toFixed(3)} SOL</span></> : <span>loading wallet…</span>}
          <button onClick={fund} disabled={!!busy}>{busy === 'funding' ? 'Funding…' : 'Fund devnet wallet'}</button>
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}
      {toast && <div className="banner info">{toast}</div>}

      <section className="hero">
        <div>
          <h1>Perp odds vs prediction-market prices</h1>
          <p>A live Basis Scout watches Jupiter perpetuals and trades pm-AMM markets when the implied probability diverges. Every run is a real devnet transaction you can verify.</p>
        </div>
        <div className="heroStats">
          <Stat label="Scout" value={scout?.status || '—'} />
          <Stat label="Trades" value={String(scout?.trades ?? 0)} />
          <Stat label="Est. PnL" value={usd(scout?.estimatedPnlUsdc)} />
          <Stat label="Scout mUSDC" value={usd(scout?.balances?.usdc)} />
        </div>
      </section>

      <section className="grid">
        <div className="col">
          <h2>Basis markets</h2>
          <div className="cards">
            {(overview?.markets || []).map((m) => (
              <button key={m.publicKey} className={`marketCard ${market?.publicKey === m.publicKey ? 'active' : ''}`} onClick={() => setSelected(m.publicKey)}>
                <div className="marketTop"><span>{m.asset}/USDT perp</span><span className="muted">{timeLeft(m.secondsLeft)}</span></div>
                <strong>{marketQuestion(m)}</strong>
                <div className="prices"><Price label="YES" value={m.yesPrice} /><Price label="NO" value={m.noPrice} /><Price label="Model" value={m.fairProb} /></div>
                <div className={`edge ${m.edge == null ? '' : m.edge >= 0 ? 'good' : 'bad'}`}>edge {pct(m.edge)}</div>
              </button>
            ))}
            {overview && !overview.markets.length && <div className="empty">No BASIS markets yet. Run <code>npm run markets:create</code>.</div>}
          </div>

          {market && (
            <div className="tradePanel">
              <h2>Trade {market.asset} market</h2>
              <div className="tradeRow">
                <div className="seg"><button className={side === 'yes' ? 'on' : ''} onClick={() => setSide('yes')}>Buy YES</button><button className={side === 'no' ? 'on' : ''} onClick={() => setSide('no')}>Buy NO</button></div>
                <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="mUSDC" />
                <button className="primary" onClick={trade} disabled={!!busy || !kp}>{busy ? busy : 'Execute on devnet'}</button>
              </div>
              <p className="muted">Burner wallet trades sign locally with no popup. pm-AMM charges a 2% fee on the USDC leg.</p>
            </div>
          )}
        </div>

        <div className="col">
          <h2>Perp feeds</h2>
          <div className="perps">
            {Object.entries(overview?.perps || {}).map(([asset, p]) => (
              <div className="perp" key={asset}><span>{asset}</span><strong>{p.price == null ? '—' : `$${p.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}</strong><em className={(p.change24h ?? 0) >= 0 ? 'good' : 'bad'}>{p.change24h == null ? '' : `${(p.change24h ?? 0) >= 0 ? '+' : ''}${p.change24h.toFixed(2)}% 24h`}</em></div>
            ))}
          </div>

          <h2>Scout ledger</h2>
          <div className="runs">
            {(overview?.runs || []).map((r, i) => (
              <a className="run" key={`${r.signature}-${i}`} href={`https://solscan.io/tx/${r.signature}?cluster=devnet`} target="_blank" rel="noreferrer">
                <span>{r.asset} {r.direction === 'usdcToYes' ? 'YES' : 'NO'} · {r.amountUsdc} mUSDC</span>
                <span className={r.edge >= 0 ? 'good' : 'bad'}>edge {pct(r.edge)}</span>
                <time>{new Date(r.at).toLocaleTimeString()}</time>
              </a>
            ))}
            {overview && !overview.runs.length && <div className="empty">Scout is watching; it trades only when |edge| ≥ {overview.config.edgeThreshold * 100}%.</div>}
          </div>

          <h2>Proof</h2>
          <div className="proof">
            <Row label="Program" value={<a href={`https://solscan.io/account/${overview?.config.programId || ''}?cluster=devnet`}>{shortKey(overview?.config.programId || '')}</a>} />
            <Row label="mUSDC" value={shortKey(overview?.config.usdcMint || '')} />
            <Row label="Scout wallet" value={scout?.wallet ? shortKey(scout.wallet) : '—'} />
            <Row label="Last tick" value={scout?.lastTickAt ? new Date(scout.lastTickAt).toLocaleTimeString() : '—'} />
            <Row label="Scout error" value={scout?.error || 'none'} />
          </div>
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) { return <div className="stat"><span>{label}</span><strong>{value}</strong></div>; }
function Price({ label, value }: { label: string; value: number | null }) { return <div className="price"><span>{label}</span><b>{pct(value)}</b></div>; }
function Row({ label, value }: { label: string; value: any }) { return <div className="proofRow"><span>{label}</span><span>{value}</span></div>; }
