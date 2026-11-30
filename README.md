# Basis Terminal

Perp odds vs prediction-market prices on Solana devnet. A live **Basis Scout** reads Jupiter perpetual market stats, prices Paradigm pm-AMM binary markets with a lognormal model, and trades through `@pm-amm/sdk` when the model edge clears a threshold. Every scout run is a real devnet transaction with a public signature.

Live demo: https://160aeb484b5985.app.lhr.life
Demo video: https://github.com/Shijas786/basis-terminal/raw/main/demo/basis-terminal-demo.mp4
Org preview: https://basis-terminal--f9ky5ask.preview.devinapps.com

## Why this exists

Prediction markets and perpetual futures price the same underlying event risk differently. Basis Terminal makes that basis visible, executable and verifiable: model probability, pm-AMM YES/NO price, edge, quote, transaction.

## Stack

- Frontend: Vite + React + TypeScript
- Backend: Node + Express serving the built app and a small scout loop
- Chain: Solana devnet, pm-AMM program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, mock USDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`
- Perp data: Jupiter Perpetuals API `market-stats`

## Run locally

```bash
npm install
npm run markets:create   # creates/uses ~/.config/basis-terminal/scout.json and seeds BASIS markets
npm run build
npm start                # http://localhost:8787
```

`SCOUT_ENABLED=0 npm start` runs the UI/API without trading. `SCOUT_TRADE_USDC`, `EDGE_THRESHOLD`, `SCOUT_INTERVAL_MS` and `SCOUT_COOLDOWN_MS` tune the scout.

## Market format

Markets are named `BASIS|ASSET|above|STRIKE|EXPIRY_TS` so the app can parse asset, strike and expiry without an oracle or metadata program. Resolution is manual by the market authority after expiry.

## Verification

- `/api/overview` returns live market state, perp prices, scout balances and the last runs.
- `/api/proof` returns the same evidence as explorer links: program, scout wallet, markets and transaction signatures.
- `/api/runs` returns the scout ledger; each entry links to a Solana devnet transaction.
- Quotes use the pm-AMM accrual-aware quote helper (`server/pm-helpers.js`) so `minOutput` matches program math.

## Honesty notes

- Devnet mUSDC is play money from the pm-AMM faucet; no mainnet funds or secrets are used.
- The model is a simple lognormal fair-value estimate with fixed volatilities; it is not financial advice and can be wrong.
- Jupiter Perpetuals API is marked work-in-progress by Jupiter; price feeds can lag or fail.
