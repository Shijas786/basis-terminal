import { useEffect, useMemo, useState } from 'react';
import type { Keypair } from '@solana/web3.js';
import { getBalances, loadOrCreateBurner, fundBurner, shortKey, getPosition, swap } from './lib/burner';

type Market = {
  publicKey: string; asset: string; strike: number; expiryTs: number; endTs: number; title: string;
  secondsLeft: number; resolved: boolean; winner: string | null; yesPrice: number; noPrice: number;
  fairProb: number | null; edge: number | null; quoteYesOut: number | null; quoteNoOut: number | null;
};
type Run = { at: string; market: string; asset: string; strike: number; direction: string; amountUsdc: number; edge: number | null; fairProb?: number; yesPrice?: number; perpPrice?: number; signature: string; source?: string };
type Quote = { quote: { out: number; fee: number; avgPrice: number }; minOut: number };
type Overview = {
  config: { programId: string; usdcMint: string; rpc: string; tradeUsdc: number; edgeThreshold: number; edgeThresholdPct?: number };
  scout: { status: string; wallet: string | null; error: string | null; lastTickAt: string | null; trades: number; spentUsdc: number; estimatedValueUsdc: number; estimatedPnlUsdc: number; balances?: { sol: number | null; usdc: number | null } | null };
  perps: Record<string, { price: number | null; change24h?: number; volume?: number; error?: string }>;
  markets: Market[];
  runs: Run[];
};

const pct = (n: number | null | undefined, digits = 1) => n == null ? '—' : `${(n * 100).toFixed(digits)}%`;
const mUsdc = (n: number | null | undefined) => n == null ? '—' : `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} mUSDC`;
const friendlyError = (e: unknown) => {
  const s = String((e as Error)?.message || e || 'unknown error');
  if (/429|rate limit|Too Many Requests/i.test(s)) return 'Solana RPC is rate-limiting devnet; showing the last cached state. Retry in a few seconds.';
  if (/account may not be used to pay transaction fees/i.test(s)) return 'Burner has no devnet SOL for fees. Fund the wallet, then trade again.';
  return s.length > 180 ? `${s.slice(0, 180)}…` : s;
};
const timeLeft = (s: number) => {
  if (s <= 0) return 'expired';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const marketQuestion = (m: Market) => `Will ${m.asset} be above $${m.strike.toLocaleString()} by ${new Date(m.expiryTs * 1000).toUTCString().slice(5, 16)} UTC?`;

export default function App() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [kp, setKp] = useState<Keypair | null>(null);
  const [balances, setBalances] = useState<{ sol: number | null; usdc: number | null }>({ sol: null, usdc: null });
  const [balanceError, setBalanceError] = useState('');
  const [position, setPosition] = useState<{ yes: number; no: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [amount, setAmount] = useState('10');
  const [side, setSide] = useState<'yes' | 'no'>('yes');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteError, setQuoteError] = useState('');
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const [toastError, setToastError] = useState(false);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const refreshBalances = async (key = kp) => {
    if (!key) return;
    const b = await getBalances(key);
    setBalances({ sol: b.sol, usdc: b.usdc });
    setBalanceError(b.error ? friendlyError(b.error) : '');
  };
  const load = async () => {
    try {
      const r = await fetch('/api/overview');
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      setOverview(j); setError(''); setUpdatedAt(Date.now());
    } catch (e) { setError(friendlyError(e)); }
  };

  useEffect(() => { const k = loadOrCreateBurner(); setKp(k); }, []);
  useEffect(() => { load(); const id = setInterval(load, 5000); return () => clearInterval(id); }, []);
  useEffect(() => { if (kp) refreshBalances(kp); const id = setInterval(() => { if (kp) refreshBalances(kp); }, 5000); return () => clearInterval(id); }, [kp]);

  const market = useMemo(() => overview?.markets.find((m) => m.publicKey === selected) || overview?.markets[0] || null, [overview, selected]);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      if (!market || !kp) { setQuote(null); setQuoteError(''); return; }
      const n = Number(amount);
      if (!amount || !Number.isFinite(n) || n <= 0) { setQuote(null); setQuoteError('Enter a positive mUSDC amount'); return; }
      setQuoteLoading(true); setQuoteError('');
      try {
        const direction = side === 'yes' ? 'usdcToYes' : 'usdcToNo';
        const r = await fetch(`/api/quote?market=${market.publicKey}&direction=${direction}&amountUsdc=${encodeURIComponent(amount)}`);
        const j = await r.json();
        if (j.error) throw new Error(j.error);
        if (!cancelled) setQuote(j as Quote);
      } catch (e) { if (!cancelled) { setQuote(null); setQuoteError(friendlyError(e)); } }
      finally { if (!cancelled) setQuoteLoading(false); }
    }, 600);
    return () => { cancelled = true; clearTimeout(t); };
  }, [market?.publicKey, side, amount, kp]);

  useEffect(() => {
    let cancelled = false;
    if (!kp || !market) { setPosition(null); return; }
    getPosition(kp, market.publicKey).then((p) => { if (!cancelled) setPosition(p); }).catch(() => { if (!cancelled) setPosition(null); });
    return () => { cancelled = true; };
  }, [kp, market?.publicKey]);

  async function fund() {
    if (!kp) return; setBusy('funding'); setToast(''); setToastError(false);
    const r = await fundBurner(kp); setBusy('');
    if (!r.ok) { setToast(`Faucet failed: ${r.reason}`); setToastError(true); return; }
    await refreshBalances(kp); setLastTx(r.signature); setToast(`Funded · mUSDC ${shortKey(r.signature)}${r.solSignature ? ` · SOL ${shortKey(r.solSignature)}` : ''}`); load();
  }

  async function trade() {
    if (!kp || !market) return;
    const n = Number(amount);
    if (!amount || !Number.isFinite(n) || n <= 0) { setToast('Enter a positive mUSDC amount'); setToastError(true); return; }
    setBusy('signing'); setToast(''); setToastError(false);
    try {
      const direction = side === 'yes' ? 'usdcToYes' : 'usdcToNo';
      let minOut = quote?.minOut;
      if (minOut == null) {
        setBusy('quote');
        const r = await fetch(`/api/quote?market=${market.publicKey}&direction=${direction}&amountUsdc=${encodeURIComponent(amount)}`);
        const j = await r.json(); if (j.error) throw new Error(j.error);
        minOut = j.minOut;
      }
      setBusy('signing');
      const sig = await swap(kp, market.publicKey, direction, Math.round(n * 1_000_000), Number(minOut));
      try {
        await fetch('/api/manual-run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ market: market.publicKey, asset: market.asset, strike: market.strike, expiryTs: market.expiryTs, direction, amountUsdc: n, edge: market.edge, fairProb: market.fairProb, yesPrice: market.yesPrice, perpPrice: overview?.perps[market.asset]?.price, signature: sig }) });
      } catch {}
      setToast(`Trade sent · ${sig}`); setLastTx(sig); setToastError(false);
      await refreshBalances(kp); load();
    } catch (e) { setToast(`Trade failed: ${friendlyError(e)}`); setToastError(true); }
    setBusy('');
  }

  const scout = overview?.scout;
  const amountNum = Number(amount);
  const amountValid = !!amount && Number.isFinite(amountNum) && amountNum > 0;
  const positionValue = market && position ? position.yes * market.yesPrice + position.no * market.noPrice : null;
  const tradeBlock = !kp ? 'loading wallet' : busy ? busy : quoteLoading ? 'quoting…' : quoteError ? quoteError : !amountValid ? 'enter amount' : balances.usdc != null && amountValid && amountNum > balances.usdc ? `need ${mUsdc(amountNum - (balances.usdc || 0))} more` : balances.sol != null && balances.sol < 0.001 ? 'need SOL for fees' : '';
  const edgePct = overview ? (overview.config.edgeThresholdPct ?? overview.config.edgeThreshold * 100) : 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="logo">◈</span> Basis Terminal <span className="devnet">Solana devnet · pm-AMM</span></div>
        <div className="walletbox">
          {kp ? <><code>{shortKey(kp.publicKey.toBase58())}</code><span>{balances.usdc == null ? '—' : `${balances.usdc.toFixed(2)} mUSDC`} · {balances.sol == null ? '—' : `${balances.sol.toFixed(3)} SOL`}{balanceError ? ' · RPC err' : ''}</span></> : <span>loading wallet…</span>}
          <button onClick={fund} disabled={!!busy}>{busy === 'funding' ? 'Funding…' : 'Fund devnet wallet'}</button>
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}
      {toast && <div className={`banner ${toastError ? 'error' : 'info'}`}>{toast}{!toastError && lastTx && <> · <a href={`https://solscan.io/tx/${lastTx}?cluster=devnet`} target="_blank" rel="noreferrer">Solscan</a></>}</div>}
      {!overview && !error && <div className="banner info">Connecting to Solana devnet and loading markets…</div>}

      <section className="hero">
        <div>
          <h1>Perp odds vs prediction-market prices</h1>
          <p>A live Basis Scout watches Jupiter perpetuals and trades pm-AMM markets when the implied probability diverges. Every run is a real devnet transaction you can verify.</p>
        </div>
        <div className="heroStats">
          <Stat label="Scout" value={scout?.status || '—'} />
          <Stat label="Ledger trades" value={String(scout?.trades ?? 0)} />
          <Stat label="Est. PnL" value={mUsdc(scout?.estimatedPnlUsdc)} />
          <Stat label="Scout balance" value={mUsdc(scout?.balances?.usdc ?? null)} />
        </div>
        <div className="muted freshness">updated {updatedAt ? new Date(updatedAt).toLocaleTimeString() : 'connecting…'} · last tick {scout?.lastTickAt ? new Date(scout.lastTickAt).toLocaleTimeString() : '—'}</div>
      </section>

      <section className="grid">
        <div className="col">
          <h2>Basis markets</h2>
          <div className="cards">
            {!overview ? <><Skeleton /><Skeleton /><Skeleton /></> : (overview.markets || []).map((m) => (
              <button key={m.publicKey} className={`marketCard ${market?.publicKey === m.publicKey ? 'active' : ''}`} onClick={() => setSelected(m.publicKey)}>
                <div className="marketTop"><span>{m.asset}/USDT perp</span><span className="muted">{timeLeft(m.secondsLeft)}</span></div>
                <strong>{marketQuestion(m)}</strong>
                <div className="prices"><Price label="YES" value={m.yesPrice} /><Price label="NO" value={m.noPrice} /><Price label="Perp model" value={m.fairProb} /></div>
                <div className={`edge ${m.edge == null ? '' : m.edge >= 0 ? 'good' : 'bad'}`}>edge {pct(m.edge)} · {m.edge == null ? '' : m.edge >= 0 ? '+ buy YES' : '− buy NO'}</div>
                <div className="muted edgeHint">edge = perp model − YES price</div>
              </button>
            ))}
            {overview && !overview.markets.length && <div className="empty">No BASIS markets yet. Run <code>npm run markets:create</code>.</div>}
          </div>

          {market && (
            <div className="tradePanel">
              <h2>Try a trade</h2>
              <p className="muted">Fund the burner first if needed. Trades sign locally with no popup; pm-AMM charges ~2% on the USDC leg.</p>
              <div className="position">
                <span>Your balance: {balances.usdc == null ? '—' : `${balances.usdc.toFixed(2)} mUSDC`}{balances.sol == null ? '' : ` · ${balances.sol.toFixed(3)} SOL`}</span>
                {position && <span>Position: {position.yes.toFixed(2)} YES · {position.no.toFixed(2)} NO{positionValue != null ? ` · ~${positionValue.toFixed(2)} mUSDC` : ''}</span>}
              </div>
              <div className="tradeRow">
                <div className="seg"><button className={side === 'yes' ? 'on' : ''} onClick={() => setSide('yes')}>Buy YES</button><button className={side === 'no' ? 'on' : ''} onClick={() => setSide('no')}>Buy NO</button></div>
                <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="mUSDC" aria-label="Amount mUSDC" />
                <button className="primary" onClick={trade} disabled={!!busy || !!tradeBlock}>{busy ? busy : 'Execute on devnet'}</button>
              </div>
              {tradeBlock && <div className="muted">Blocked: {tradeBlock}</div>}
              <div className={`quoteBox ${quoteError ? 'bad' : ''}`}>
                {quoteLoading ? 'Quoting devnet pm-AMM…' : quoteError ? quoteError : quote ? `Pay ${amount} mUSDC → ~${(quote.quote.out / 1e6).toFixed(2)} ${side === 'yes' ? 'YES' : 'NO'} · min ${(quote.minOut / 1e6).toFixed(2)} · fee ~2%` : 'Enter an amount to preview the quote.'}
              </div>
            </div>
          )}
        </div>

        <div className="col">
          <h2>Perp feeds</h2>
          <div className="perps">
            {!overview ? <><Skeleton small /><Skeleton small /><Skeleton small /></> : Object.entries(overview.perps || {}).map(([asset, p]) => (
              <div className="perp" key={asset}><span>{asset}</span><strong>{p.price == null ? '—' : `$${p.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}</strong><em className={(p.change24h ?? 0) >= 0 ? 'good' : 'bad'}>{p.change24h == null ? '' : `${(p.change24h ?? 0) >= 0 ? '+' : ''}${p.change24h.toFixed(2)}% 24h`}</em></div>
            ))}
          </div>

          <h2>Scout ledger</h2>
          <div className="runs">
            {!overview ? <><Skeleton small /><Skeleton small /><Skeleton small /></> : (overview.runs || []).map((r, i) => (
              <a className="run" key={`${r.signature}-${i}`} href={`https://solscan.io/tx/${r.signature}?cluster=devnet`} target="_blank" rel="noreferrer">
                <span>{r.source === 'manual' ? 'you' : 'scout'} · {r.asset} {r.direction === 'usdcToYes' ? 'YES' : 'NO'} · {r.amountUsdc} mUSDC <span className="muted">Solscan ↗</span></span>
                <span className={r.edge == null ? '' : r.edge >= 0 ? 'good' : 'bad'}>edge {pct(r.edge)}</span>
                <time>{new Date(r.at).toLocaleTimeString()}</time>
              </a>
            ))}
            {overview && !overview.runs.length && <div className="empty">Scout is watching; it trades only when |edge| ≥ {edgePct.toFixed(2)}%.</div>}
          </div>

          <h2>Proof</h2>
          <div className="proof">
            <Row label="Program" value={<a href={`https://solscan.io/account/${overview?.config.programId || ''}?cluster=devnet`}>{shortKey(overview?.config.programId || '')}</a>} />
            <Row label="mUSDC mint" value={<a href={`https://solscan.io/account/${overview?.config.usdcMint || ''}?cluster=devnet`}>{shortKey(overview?.config.usdcMint || '')}</a>} />
            <Row label="Scout wallet" value={scout?.wallet ? <a href={`https://solscan.io/address/${scout.wallet}?cluster=devnet`}>{shortKey(scout.wallet)}</a> : '—'} />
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
function Skeleton({ small = false }: { small?: boolean }) { return <div className={`skeleton ${small ? 'small' : ''}`} />; }
