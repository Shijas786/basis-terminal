# Basis Terminal — hackathon submission draft

## One-liner
Basis Terminal is an autonomous Solana trading scout that compares Jupiter perpetual-futures implied odds with pm-AMM prediction-market prices and takes the basis on devnet.

## Problem
Prediction markets and perpetual futures price the same real-world outcome differently. Manual traders rarely monitor both venues at once, so cross-venue basis disappears before anyone can act.

## What it does
- Reads live Jupiter Perpetuals market stats for SOL, ETH and BTC.
- Prices binary pm-AMM markets of the form `BASIS|ASSET|above|STRIKE|EXPIRY` with a lognormal terminal-price model.
- Computes edge = fair probability − pm-AMM YES price and swaps USDC→YES/NO when edge clears a threshold.
- Runs every decision as a real devnet transaction through `@pm-amm/sdk`; every run is written to a public ledger at `/api/runs`.
- Shows live market cards, perp feeds, scout ledger and a burner-wallet manual trade panel.

## Why it fits the hackathon
- **Perps + prediction markets in one product:** Jupiter Perpetuals supply the reference price; pm-AMM supplies the on-chain binary markets.
- **pm-AMM is core, not mocked:** markets are created, swapped, quoted and settled through the real pm-AMM program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` on devnet.
- **Verifiable:** judges can open the app, inspect `/api/overview`, `/api/quote`, `/api/runs`, click Solscan transaction links, and place their own burner-wallet trade.
- **Autonomous agent angle:** the scout keeps running server-side and accumulates an auditable trade ledger without custodial wallet popups.

## Links to fill before submitting
- Demo: https://basis-terminal--f9ky5ask.preview.devinapps.com
- Repo: _pending public repo approval_
- Demo video: _pending recording after markets/trades are live_
- Devnet program: https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet
- Scout wallet: `4tqTPvTJdYtNQrdwhpkBUpzuvgTx2RTuPsTW8msjEQRg`

## Evidence checklist
- [ ] Three BASIS markets created on pm-AMM devnet (SOL/ETH/BTC above-strike, expiry Dec 5 21:00 UTC)
- [ ] At least one scout swap signature in `/api/runs`
- [ ] At least one manual burner-wallet swap signature
- [ ] `/api/quote` minOut matches accrual-aware reserves
- [ ] Demo video shows live tick → edge → transaction → ledger

## Honest limitations
- Devnet only; prices are play-money mUSDC and volatility inputs are approximations, not calibrated options surfaces.
- Jupiter Perpetuals API is read-only here; the scout does not take perp positions.
- Markets resolve manually by the creator after expiry; production would use an oracle adapter and dispute window.
