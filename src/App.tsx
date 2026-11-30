import { useEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties } from 'react';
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
  config: { programId: string; usdcMint: string; rpc: string; tradeUsdc: number; edgeThreshold: number; edgeThresholdPct?: number; intervalMs?: number };
  scout: { status: string; wallet: string | null; error: string | null; lastTickAt: string | null; trades: number; spentUsdc: number; estimatedValueUsdc: number; estimatedPnlUsdc: number; balances?: { sol: number | null; usdc: number | null } | null };
  perps: Record<string, { price: number | null; change24h?: number; volume?: number; error?: string }>;
  markets: Market[];
  runs: Run[];
};

type Pt = { t: number; yes: number; model: number };
const REPO = 'https://github.com/Shijas786/basis-terminal';
const PRESETS = [5, 10, 25, 50];
const pct = (n: number | null | undefined, digits = 1) => n == null ? '—' : `${(n * 100).toFixed(digits)}%`;
const signedPct = (n: number | null | undefined, digits = 1) => n == null ? '—' : `${n >= 0 ? '+' : ''}${(n * 100).toFixed(digits)}%`;
const num = (n: number | null | undefined, d = 2) => n == null ? '—' : n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
const usd = (n: number | null | undefined) => n == null ? '—' : `$${n.toLocaleString(undefined, { maximumFractionDigits: n > 1000 ? 0 : 2 })}`;
const sol = (sig: string, kind = 'tx') => `https://solscan.io/${kind}/${sig}?cluster=devnet`;
const friendlyError = (e: unknown) => {
  const s = String((e as Error)?.message || e || 'unknown error');
  if (/429|rate limit|Too Many Requests/i.test(s)) return 'Solana devnet RPC is rate-limiting; showing the last cached state. Retry in a few seconds.';
  if (/account may not be used to pay transaction fees/i.test(s)) return 'Your burner has no devnet SOL for fees. Fund the wallet, then trade again.';
  return s.length > 180 ? `${s.slice(0, 180)}…` : s;
};
const timeLeft = (s: number) => {
  if (s <= 0) return 'expired';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const ago = (iso: string | null | undefined, now: number) => {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
};
const expiryLabel = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';

export default function App() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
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
  const [burst, setBurst] = useState(0);
  const [heroIdx, setHeroIdx] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [freshSigs, setFreshSigs] = useState<Set<string>>(new Set());
  const hist = useRef<Record<string, Pt[]>>({});
  const seen = useRef<Set<string> | null>(null);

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
      const t = Date.now();
      for (const m of (j.markets || []) as Market[]) {
        if (m.fairProb == null) continue;
        const arr = (hist.current[m.publicKey] ||= []);
        arr.push({ t, yes: m.yesPrice, model: m.fairProb });
        if (arr.length > 120) arr.shift();
      }
      setOverview(j); setError('');
    } catch (e) { setError(friendlyError(e)); }
  };

  useEffect(() => { setKp(loadOrCreateBurner()); }, []);
  useEffect(() => { load(); const id = setInterval(load, 5000); return () => clearInterval(id); }, []);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  useEffect(() => { if (kp) refreshBalances(kp); const id = setInterval(() => { if (kp) refreshBalances(kp); }, 8000); return () => clearInterval(id); }, [kp]);

  useEffect(() => { if (heroPaused) return; const id = setInterval(() => setHeroIdx((i) => i + 1), 6500); return () => clearInterval(id); }, [heroPaused]);
  useEffect(() => {
    if (!toast || toastError) return;
    const id = setTimeout(() => setToast(''), 9000); return () => clearTimeout(id);
  }, [toast, toastError]);
  useEffect(() => {
    if (!overview) return;
    const sigs = overview.runs.map((r) => r.signature);
    if (!seen.current) { seen.current = new Set(sigs); return; }
    const fresh = sigs.filter((x) => !seen.current!.has(x));
    if (!fresh.length) return;
    fresh.forEach((x) => seen.current!.add(x));
    setFreshSigs(new Set(fresh));
    const id = setTimeout(() => setFreshSigs(new Set()), 4000); return () => clearTimeout(id);
  }, [overview]);
  useEffect(() => {
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.08 });
    document.querySelectorAll('.reveal:not(.in)').forEach((el) => io.observe(el));
    const fallback = setTimeout(() => document.querySelectorAll('.reveal:not(.in)').forEach((el) => el.classList.add('in')), 2500);
    return () => { io.disconnect(); clearTimeout(fallback); };
  }, [!!overview]);

  const market = useMemo(() => overview?.markets.find((m) => m.publicKey === selected) || overview?.markets[0] || null, [overview, selected]);
  const threshold = overview ? overview.config.edgeThreshold : 0.04;

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      if (!market || !kp) { setQuote(null); setQuoteError(''); return; }
      const n = Number(amount);
      if (!amount || !Number.isFinite(n) || n <= 0) { setQuote(null); setQuoteError('Enter a positive mUSDC amount'); return; }
      if (n > 10000) { setQuote(null); setQuoteError('Max 10,000 mUSDC per trade'); return; }
      setQuoteLoading(true); setQuoteError('');
      try {
        const direction = side === 'yes' ? 'usdcToYes' : 'usdcToNo';
        const r = await fetch(`/api/quote?market=${market.publicKey}&direction=${direction}&amountUsdc=${encodeURIComponent(amount)}`);
        const j = await r.json();
        if (j.error) throw new Error(j.error);
        if (!cancelled) setQuote(j as Quote);
      } catch (e) { if (!cancelled) { setQuote(null); setQuoteError(friendlyError(e)); } }
      finally { if (!cancelled) setQuoteLoading(false); }
    }, 500);
    return () => { cancelled = true; clearTimeout(t); };
  }, [market?.publicKey, side, amount, kp]);

  useEffect(() => {
    let cancelled = false;
    if (!kp || !market) { setPosition(null); return; }
    getPosition(kp, market.publicKey).then((p) => { if (!cancelled) setPosition(p); }).catch(() => { if (!cancelled) setPosition(null); });
    return () => { cancelled = true; };
  }, [kp, market?.publicKey, lastTx]);

  async function fund() {
    if (!kp) return; setBusy('Funding…'); setToast(''); setToastError(false);
    const r = await fundBurner(kp); setBusy('');
    if (!r.ok) { setToast(`Faucet failed: ${r.reason}`); setToastError(true); return; }
    await refreshBalances(kp); setLastTx(r.signature); setToast('Wallet funded with devnet mUSDC' + (r.solSignature ? ' and SOL for fees' : '')); load();
  }

  async function trade() {
    if (!kp || !market) return;
    const n = Number(amount);
    if (!amount || !Number.isFinite(n) || n <= 0) { setToast('Enter a positive mUSDC amount'); setToastError(true); return; }
    setBusy('Signing…'); setToast(''); setToastError(false);
    try {
      const direction = side === 'yes' ? 'usdcToYes' : 'usdcToNo';
      let minOut = quote?.minOut;
      if (minOut == null) {
        setBusy('Quoting…');
        const r = await fetch(`/api/quote?market=${market.publicKey}&direction=${direction}&amountUsdc=${encodeURIComponent(amount)}`);
        const j = await r.json(); if (j.error) throw new Error(j.error);
        minOut = j.minOut;
      }
      setBusy('Confirming…');
      const sig = await swap(kp, market.publicKey, direction, Math.round(n * 1_000_000), Number(minOut));
      try {
        await fetch('/api/manual-run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ market: market.publicKey, asset: market.asset, strike: market.strike, expiryTs: market.expiryTs, direction, amountUsdc: n, edge: market.edge, fairProb: market.fairProb, yesPrice: market.yesPrice, perpPrice: overview?.perps[market.asset]?.price, signature: sig }) });
      } catch {}
      setToast(`Bought ${side.toUpperCase()} on ${market.asset} > $${market.strike.toLocaleString()} for ${n} mUSDC`); setLastTx(sig); setToastError(false); setBurst((b) => b + 1);
      await refreshBalances(kp); load();
    } catch (e) { setToast(`Trade failed: ${friendlyError(e)}`); setToastError(true); }
    setBusy('');
  }

  const scout = overview?.scout;
  const amountNum = Number(amount);
  const amountValid = !!amount && Number.isFinite(amountNum) && amountNum > 0;
  const positionValue = market && position ? position.yes * market.yesPrice + position.no * market.noPrice : null;
  const needsFunds = balances.usdc != null && (balances.usdc < 1 || (balances.sol != null && balances.sol < 0.001));
  const tradeBlock = !kp ? 'Loading wallet…' : quoteLoading ? 'Quoting…' : quoteError ? quoteError : !amountValid ? 'Enter an amount' : balances.usdc != null && amountNum > balances.usdc ? 'Insufficient mUSDC — fund your wallet' : balances.sol != null && balances.sol < 0.001 ? 'Need devnet SOL for fees — fund your wallet' : '';
  const receive = quote ? quote.quote.out / 1e6 : null;
  const avgPrice = receive ? amountNum / receive : null;
  const payout = receive;
  const scoutLive = scout?.status === 'running';
  const pnl = scout?.estimatedPnlUsdc ?? null;
  const heroMarket = overview?.markets.length ? overview.markets[heroIdx % overview.markets.length] : null;
  const heroPts: Pt[] = heroMarket ? [
    ...(overview?.runs || []).filter((r) => r.market === heroMarket.publicKey && r.fairProb != null && r.yesPrice != null).map((r) => ({ t: new Date(r.at).getTime(), yes: r.yesPrice!, model: r.fairProb! })),
    ...(hist.current[heroMarket.publicKey] || []),
  ].sort((a, b) => a.t - b.t) : [];
  const tickerItems = overview ? [
    ...Object.entries(overview.perps || {}).map(([a, p]) => ({ key: `p-${a}`, el: <><AssetIcon asset={a} small /><b>{a}-PERP</b><Flash value={p.price} className="mono">{usd(p.price)}</Flash><span className={`mono ${(p.change24h ?? 0) >= 0 ? 'up' : 'down'}`}>{p.change24h == null ? '' : `${p.change24h >= 0 ? '▲' : '▼'} ${Math.abs(p.change24h).toFixed(2)}%`}</span></> })),
    ...overview.markets.map((m) => ({ key: `m-${m.publicKey}`, el: <><b>{m.asset} &gt; ${m.strike.toLocaleString()}</b><span className="mono yesTxt">YES {pct(m.yesPrice)}</span><span className="mono dim">perp {pct(m.fairProb)}</span></> })),
  ] : [];

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href="#top">
          <Logo />
          <span className="brandName">Odds<span>gap</span></span>
          <span className="tag">DEVNET</span>
        </a>
        <nav className="nav">
          <a href="#markets">Markets</a><a href="#ledger">Ledger</a><a href="#proof">Proof</a><a href={REPO} target="_blank" rel="noreferrer">GitHub ↗</a>
        </nav>
        <div className="wallet">
          {kp ? (
            <a className="walletChip" href={sol(kp.publicKey.toBase58(), 'account')} target="_blank" rel="noreferrer" title="Your devnet burner wallet">
              <span className="dot" />
              <span className="mono">{shortKey(kp.publicKey.toBase58())}</span>
              <span className="walletBal mono">{balances.usdc == null ? '—' : num(balances.usdc)} <small>mUSDC</small></span>
              <span className="walletBal mono dim">{balances.sol == null ? '—' : num(balances.sol, 3)} <small>SOL</small></span>
              {balanceError && <span className="warnBadge" title={balanceError}>RPC</span>}
            </a>
          ) : <span className="dim">Loading wallet…</span>}
          <button className={needsFunds ? 'btn accent' : 'btn'} onClick={fund} disabled={!!busy}>{busy === 'Funding…' ? 'Funding…' : 'Get devnet funds'}</button>
        </div>
      </header>

      <div className="ticker">
        <div className="marquee">
          {overview ? <div className="track">{[0, 1].map((k) => <div className="trackHalf" key={k} aria-hidden={k === 1}>{[...tickerItems, ...tickerItems].map((it, i) => <span className="tick" key={`${it.key}-${i}`}>{it.el}</span>)}</div>)}</div> : <span className="tick dim">Connecting to Jupiter Perps…</span>}
        </div>
        <span className={`live ${scoutLive ? 'on' : 'off'}`}><span className="pulse" />Scout {scout?.status || 'connecting'} · tick {ago(scout?.lastTickAt, now)}</span>
      </div>

      {error && <div className="banner error">{error}</div>}
      {toast && <div key={toast} className={`banner toast ${toastError ? 'error' : 'ok'}`}><span>{toast}</span>{!toastError && lastTx && <a href={sol(lastTx)} target="_blank" rel="noreferrer">View on Solscan ↗</a>}<button className="x" onClick={() => setToast('')} aria-label="Dismiss">×</button></div>}

      <Confetti burst={burst} />
      <section className="hero" id="top">
        <div className="heroCopy">
          <div className="eyebrow">Jupiter Perps × pm-AMM on Solana</div>
          <h1>Perps already price the odds.<br /><span className="grad">Oddsgap trades the gap.</span></h1>
          <p>Gap Scout turns live Jupiter perp prices into a fair probability for each prediction market, then buys the cheap side on pm-AMM when the gap clears {pct(threshold, 0)}. Every trade is a real devnet transaction.</p>
          <ol className="steps">
            <li><span>1</span><div><b>Read the perp</b><small>Jupiter SOL / ETH / BTC mark price</small></div></li>
            <li><span>2</span><div><b>Model the odds</b><small>Lognormal P(price &gt; strike at expiry)</small></div></li>
            <li><span>3</span><div><b>Trade the gap</b><small>Swap on pm-AMM when |edge| ≥ {pct(threshold, 0)}</small></div></li>
          </ol>
        </div>
        {heroMarket ? (
          <div className="gapCard" onMouseEnter={() => setHeroPaused(true)} onMouseLeave={() => setHeroPaused(false)}>
            <div className="gapSlide" key={heroMarket.publicKey}>
              <div className="gapTop">
                <AssetIcon asset={heroMarket.asset} />
                <div><small className="dim">Live gap</small><strong>{heroMarket.asset} above ${heroMarket.strike.toLocaleString()}</strong></div>
                <span className={`chip ${heroMarket.edge != null && Math.abs(heroMarket.edge) >= threshold ? (heroMarket.edge >= 0 ? 'chipYes' : 'chipNo') : 'chipFlat'}`}>{heroMarket.edge != null && Math.abs(heroMarket.edge) >= threshold ? 'Signal' : 'In band'}</span>
              </div>
              <div className="versus">
                <div><small>Perps say</small><b className="mono up"><Num value={heroMarket.fairProb == null ? null : heroMarket.fairProb * 100} fmt={(n) => `${n.toFixed(1)}%`} countUp={false} /></b></div>
                <div className="gapNum"><small>Gap</small><b className="mono"><Num value={heroMarket.edge == null ? null : heroMarket.edge * 100} fmt={(n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}`} countUp={false} /></b></div>
                <div className="r"><small>Market says</small><b className="mono violet"><Num value={heroMarket.yesPrice * 100} fmt={(n) => `${n.toFixed(1)}%`} countUp={false} /></b></div>
              </div>
              <Spark pts={heroPts} />
              <div className="sparkLegend"><span><i className="lg model" />perp-implied odds</span><span><i className="lg yes" />pm-AMM YES</span><span className="dim">scout trades + live ticks</span></div>
            </div>
            <div className="gapFoot">
              <div className="dots">{overview!.markets.map((m, i) => <button key={m.publicKey} aria-label={`Show ${m.asset}`} className={heroMarket.publicKey === m.publicKey ? 'on' : ''} onClick={() => setHeroIdx(i)} />)}</div>
              <a className="btn small" href="#trade" onClick={() => setSelected(heroMarket.publicKey)}>Trade this gap →</a>
            </div>
          </div>
        ) : <div className="gapCard"><Skeleton /></div>}
      </section>

      <section className="kpiRow reveal">
          <Kpi label="Scout" value={<span className={`status ${scoutLive ? 'on' : 'off'}`}><span className="pulse" />{scout?.status || '—'}</span>} sub={`every ${Math.round((overview?.config.intervalMs ?? 20000) / 1000)}s`} />
        <Kpi label="Trades on-chain" value={<Num value={scout?.trades} fmt={(n) => String(Math.round(n))} />} sub={`${num(scout?.spentUsdc ?? null, 0)} mUSDC deployed`} />
        <Kpi label="Est. PnL" value={<span className={pnl == null ? '' : pnl >= 0 ? 'up' : 'down'}><Num value={pnl} fmt={(n) => `${n >= 0 ? '+' : ''}${num(n)}`} /></span>} sub="marked at pm-AMM prices" />
        <Kpi label="Scout bankroll" value={<Num value={scout?.balances?.usdc ?? null} fmt={(n) => num(n, 1)} />} sub="mUSDC available" />
        </section>

      <main className="layout">
        <section className="panel reveal" id="markets">
          <div className="panelHead">
            <h2>Markets</h2>
            <div className="legend"><span><i className="lg yes" />pm-AMM YES price</span><span><i className="lg model" />Perp-implied odds</span></div>
          </div>
          <div className="marketList">
            {!overview ? <><Skeleton /><Skeleton /><Skeleton /></> : overview.markets.map((m, idx) => {
              const signal = m.edge != null && Math.abs(m.edge) >= threshold;
              const perp = overview.perps[m.asset]?.price ?? null;
              return (
                <button key={m.publicKey} style={{ animationDelay: `${idx * 90}ms` }} className={`market ${market?.publicKey === m.publicKey ? 'active' : ''}`} onClick={() => setSelected(m.publicKey)}>
                  <div className="mHead">
                    <AssetIcon asset={m.asset} />
                    <div className="mTitle">
                      <strong>{m.asset} above ${m.strike.toLocaleString()}</strong>
                      <small>Resolves {expiryLabel(m.expiryTs)} · {timeLeft(m.secondsLeft)} left · spot {usd(perp)}</small>
                    </div>
                    <span className={`chip ${signal ? (m.edge! >= 0 ? 'chipYes' : 'chipNo') : 'chipFlat'}`}>{signal ? (m.edge! >= 0 ? 'Signal · YES cheap' : 'Signal · NO cheap') : 'In band'}</span>
                  </div>
                  <ProbBar yes={m.yesPrice} model={m.fairProb} />
                  <div className="mStats">
                    <div><small>YES</small><Flash value={m.yesPrice}><b className="mono yesTxt">{pct(m.yesPrice)}</b></Flash></div>
                    <div><small>NO</small><b className="mono noTxt">{pct(m.noPrice)}</b></div>
                    <div><small>Perp odds</small><Flash value={m.fairProb}><b className="mono">{pct(m.fairProb)}</b></Flash></div>
                    <div><small>Edge</small><b className={`mono ${m.edge == null ? '' : m.edge >= 0 ? 'up' : 'down'}`}>{signedPct(m.edge)}</b></div>
                  </div>
                </button>
              );
            })}
            {overview && !overview.markets.length && <div className="empty">No BASIS markets yet. Run <code>npm run markets:create</code>.</div>}
          </div>
        </section>

        <aside className="ticket panel reveal" id="trade">
          {!market ? <Skeleton /> : <>
            <div className="ticketHead">
              <AssetIcon asset={market.asset} />
              <div><small className="dim">Trade</small><strong>{market.asset} above ${market.strike.toLocaleString()}</strong></div>
            </div>
            <div className="sides">
              <span className={`sidePill ${side}`} />
              <button className={`side yes ${side === 'yes' ? 'on' : ''}`} onClick={() => setSide('yes')}><span>Buy YES</span><b className="mono">{pct(market.yesPrice)}</b></button>
              <button className={`side no ${side === 'no' ? 'on' : ''}`} onClick={() => setSide('no')}><span>Buy NO</span><b className="mono">{pct(market.noPrice)}</b></button>
            </div>
            {market.edge != null && <div className="hint">Perp odds are <b>{pct(market.fairProb)}</b> vs YES at <b>{pct(market.yesPrice)}</b> — the model favors <b className={market.edge >= 0 ? 'yesTxt' : 'noTxt'}>{market.edge >= 0 ? 'YES' : 'NO'}</b> by {pct(Math.abs(market.edge))}.</div>}
            <label className="field">
              <div className="fieldTop"><span>Amount</span><span className="dim">Balance {balances.usdc == null ? '—' : num(balances.usdc)} mUSDC</span></div>
              <div className="inputWrap"><input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} inputMode="decimal" placeholder="0.00" aria-label="Amount in mUSDC" /><span>mUSDC</span></div>
            </label>
            <div className="presets">{PRESETS.map((p) => <button key={p} className={Number(amount) === p ? 'on' : ''} onClick={() => setAmount(String(p))}>{p}</button>)}{balances.usdc != null && balances.usdc > 0 && <button onClick={() => setAmount(String(Math.floor(Math.min(balances.usdc!, 10000))))}>Max</button>}</div>
            <div className={`quote ${quoteError ? 'bad' : ''}`}>
              {quoteError ? <div className="qErr">{quoteError}</div> : <>
                <QRow label="You receive" value={quoteLoading ? '…' : receive == null ? '—' : `${num(receive)} ${side.toUpperCase()}`} />
                <QRow label="Avg price" value={quoteLoading ? '…' : avgPrice == null ? '—' : `${(avgPrice * 100).toFixed(1)}¢`} />
                <QRow label="Min received (1% slippage)" value={quoteLoading || !quote ? '—' : num(quote.minOut / 1e6)} />
                <QRow label="Payout if right" value={quoteLoading || payout == null ? '—' : `${num(payout)} mUSDC`} strong />
              </>}
            </div>
            <button className={`btn cta ${side}`} onClick={trade} disabled={!!busy || !!tradeBlock}>{busy || (tradeBlock ? tradeBlock : `Buy ${side.toUpperCase()} · ${amount} mUSDC`)}</button>
            {needsFunds && <button className="btn ghost" onClick={fund} disabled={!!busy}>Get 1,000 devnet mUSDC + SOL</button>}
            <div className="positionBox">
              <div className="fieldTop"><span>Your position</span>{positionValue != null && <span className="mono">≈ {num(positionValue)} mUSDC</span>}</div>
              <div className="posRow"><span className="yesTxt mono">{position ? num(position.yes) : '—'} YES</span><span className="noTxt mono">{position ? num(position.no) : '—'} NO</span></div>
            </div>
            <p className="fine">Devnet burner wallet stored in your browser · signs locally, no wallet popup · pm-AMM fee ~2%.</p>
          </>}
        </aside>
      </main>

      <section className="lower">
        <section className="panel reveal" id="ledger">
          <div className="panelHead"><h2>Trade ledger</h2><span className="dim">scout + manual trades, newest first</span></div>
          {!overview ? <Skeleton /> : overview.runs.length ? (
            <div className="tableWrap"><table>
              <thead><tr><th>Time</th><th>By</th><th>Market</th><th>Side</th><th className="r">Size</th><th className="r">Edge</th><th className="r">Tx</th></tr></thead>
              <tbody>{overview.runs.map((r, i) => (
                <tr key={`${r.signature}-${i}`} className={freshSigs.has(r.signature) ? 'fresh' : ''}>
                  <td className="mono dim">{new Date(r.at).toLocaleTimeString()}</td>
                  <td><span className={`who ${r.source === 'manual' ? 'you' : ''}`}>{r.source === 'manual' ? 'Trader' : 'Scout'}</span></td>
                  <td>{r.asset} &gt; ${r.strike?.toLocaleString()}</td>
                  <td><span className={r.direction === 'usdcToYes' ? 'yesTxt' : 'noTxt'}>{r.direction === 'usdcToYes' ? 'YES' : 'NO'}</span></td>
                  <td className="r mono">{r.amountUsdc}</td>
                  <td className={`r mono ${r.edge == null ? '' : r.edge >= 0 ? 'up' : 'down'}`}>{signedPct(r.edge)}</td>
                  <td className="r"><a className="mono" href={sol(r.signature)} target="_blank" rel="noreferrer">{r.signature.slice(0, 6)}… ↗</a></td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <div className="empty">Scout is watching. It trades when |edge| ≥ {pct(threshold, 0)}.</div>}
        </section>

        <section className="panel reveal" id="proof">
          <div className="panelHead"><h2>Verify on-chain</h2></div>
          <div className="proof">
            <ProofRow label="pm-AMM program" value={overview?.config.programId} kind="account" />
            <ProofRow label="mUSDC mint" value={overview?.config.usdcMint} kind="account" />
            <ProofRow label="Scout wallet" value={scout?.wallet} kind="account" />
            {overview?.markets.map((m) => <ProofRow key={m.publicKey} label={`${m.asset} > $${m.strike.toLocaleString()} market`} value={m.publicKey} kind="account" />)}
            <div className="proofApis"><a href="/api/proof" target="_blank" rel="noreferrer">/api/proof</a><a href="/api/overview" target="_blank" rel="noreferrer">/api/overview</a><a href="/api/runs" target="_blank" rel="noreferrer">/api/runs</a></div>
            {scout?.error && <div className="banner error small">Scout: {friendlyError(scout.error)}</div>}
          </div>
        </section>
      </section>

      <footer className="footer">
        <span>Oddsgap · Solana Perps &amp; Prediction Markets Hackathon</span>
        <span>Prices: Jupiter Perps API · Markets: pm-AMM (Paradigm) · <a href={REPO} target="_blank" rel="noreferrer">Source</a></span>
      </footer>
    </div>
  );
}

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden>
      <defs><linearGradient id="og" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#9945FF" /><stop offset="1" stopColor="#14F195" /></linearGradient></defs>
      <rect x="1.5" y="1.5" width="29" height="29" rx="9" fill="#0b0f19" stroke="url(#og)" strokeWidth="2" />
      <path d="M7 21.5 C 12 21.5, 14 11, 25 10" stroke="#14F195" strokeWidth="2.6" fill="none" strokeLinecap="round" />
      <path d="M7 24 C 13 24, 16.5 16.5, 25 16" stroke="#9945FF" strokeWidth="2.6" fill="none" strokeLinecap="round" />
    </svg>
  );
}
function AssetIcon({ asset, small = false }: { asset: string; small?: boolean }) {
  return <img className={`asset ${small ? 'sm' : ''}`} src={`/assets/${asset.toLowerCase()}.svg`} alt={asset} width={small ? 18 : 36} height={small ? 18 : 36} />;
}
function useAnimated(value: number | null | undefined, countUp = true, ms = 800) {
  const [v, setV] = useState<number | null>(countUp ? null : value ?? null);
  const from = useRef<number | null>(countUp ? null : value ?? null);
  useEffect(() => {
    if (value == null) { setV(null); return; }
    const start = from.current ?? 0; const t0 = performance.now(); let raf = 0;
    const step = (t: number) => {
      const k = Math.max(0, Math.min(1, (t - t0) / ms)); const cur = start + (value - start) * (1 - Math.pow(1 - k, 3));
      setV(cur); from.current = cur; if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step); return () => cancelAnimationFrame(raf);
  }, [value]);
  return v;
}
function Num({ value, fmt, countUp = true }: { value: number | null | undefined; fmt: (n: number) => string; countUp?: boolean }) { const v = useAnimated(value, countUp); return <>{v == null ? '—' : fmt(v)}</>; }
function Flash({ value, children, className = '' }: { value: number | null | undefined; children: ReactNode; className?: string }) {
  const prev = useRef(value); const [f, setF] = useState('');
  useEffect(() => {
    const p = prev.current; prev.current = value;
    if (p == null || value == null || p === value) return;
    setF(value > p ? 'flashUp' : 'flashDown'); const id = setTimeout(() => setF(''), 900); return () => clearTimeout(id);
  }, [value]);
  return <span className={`flash ${className} ${f}`}>{children}</span>;
}
function Spark({ pts }: { pts: Pt[] }) {
  if (pts.length < 2) return <div className="sparkEmpty">Collecting live ticks…</div>;
  const W = 340, H = 96, t0 = pts[0].t, span = Math.max(1, pts[pts.length - 1].t - t0);
  const vals = pts.flatMap((p) => [p.yes, p.model]); let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(0.01, (hi - lo) * 0.3); lo -= pad; hi += pad;
  const x = (t: number) => (((t - t0) / span) * W).toFixed(1); const y = (v: number) => (H - ((v - lo) / (hi - lo)) * H).toFixed(1);
  const line = (k: 'yes' | 'model') => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t)},${y(p[k])}`).join(' ');
  const area = `${line('model')} ${[...pts].reverse().map((p) => `L${x(p.t)},${y(p.yes)}`).join(' ')} Z`;
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="spark">
      <path d={area} className="sparkArea" />
      <path d={line('yes')} className="sparkLine yes" pathLength={1} />
      <path d={line('model')} className="sparkLine model" pathLength={1} />
      <circle cx={x(last.t)} cy={y(last.model)} r="3.5" className="sparkDot model" />
      <circle cx={x(last.t)} cy={y(last.yes)} r="3.5" className="sparkDot yes" />
    </svg>
  );
}
const CONFETTI = ['#14F195', '#9945FF', '#c9a8ff', '#ffd27a', '#ff5c7a', '#7aa2ff'];
function Confetti({ burst }: { burst: number }) {
  const pieces = useMemo(() => Array.from({ length: 80 }, (_, i) => ({ i, left: Math.random() * 100, delay: Math.random() * 0.35, dur: 1.6 + Math.random() * 1.4, drift: (Math.random() - 0.5) * 260, rot: Math.random() * 360, color: CONFETTI[i % CONFETTI.length] })), [burst]);
  if (!burst) return null;
  return <div className="confetti" key={burst} aria-hidden>{pieces.map((p) => <i key={p.i} style={{ left: `${p.left}%`, background: p.color, animationDelay: `${p.delay}s`, animationDuration: `${p.dur}s`, ['--drift' as string]: `${p.drift}px`, ['--rot' as string]: `${p.rot}deg` } as CSSProperties} />)}</div>;
}
function ProbBar({ yes, model }: { yes: number; model: number | null }) {
  const lo = model == null ? yes : Math.min(yes, model), hi = model == null ? yes : Math.max(yes, model);
  return (
    <div className="prob">
      <div className="probTrack">
        <div className="probFill" style={{ width: `${yes * 100}%` }} />
        {model != null && <div className={`probGap ${model >= yes ? 'up' : 'down'}`} style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />}
        {model != null && <div className="probModel" style={{ left: `${model * 100}%` }} />}
      </div>
      <div className="probScale"><span>0%</span><span>50%</span><span>100%</span></div>
    </div>
  );
}
function Kpi({ label, value, sub }: { label: string; value: any; sub?: string }) { return <div className="kpi"><small>{label}</small><strong>{value}</strong>{sub && <span>{sub}</span>}</div>; }
function QRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) { return <div className={`qRow ${strong ? 'strong' : ''}`}><span>{label}</span><span className="mono">{value}</span></div>; }
function ProofRow({ label, value, kind }: { label: string; value?: string | null; kind: string }) {
  return <div className="proofRow"><span>{label}</span>{value ? <a className="mono" href={sol(value, kind)} target="_blank" rel="noreferrer">{shortKey(value)} ↗</a> : <span>—</span>}</div>;
}
function Skeleton() { return <div className="skeleton" />; }
