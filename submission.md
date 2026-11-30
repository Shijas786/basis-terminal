# Basis Terminal — hackathon submission draft

## One-liner
Basis Terminal is an autonomous Solana trading scout that compares Jupiter perpetual-futures implied odds with pm-AMM prediction-market prices and takes the basis on devnet.

## Problem
Prediction markets and perpetual futures price the same real-world outcome differently. Manual traders rarely monitor both venues at once, so cross-venue basis disappears before anyone can act.

## What it does
- Reads live Jupiter Perpetuals market stats for SOL, ETH and BTC.
- Prices binary pm-AMM markets of the form `BASIS|ASSET|above|STRIKE|EXPIRY` with a lognormal terminal-price model.
- Computes edge = fair probability − pm-AMM YES price and swaps USDC→YES/NO when edge clears a threshold.
- Runs every decision as a real devnet transaction through `@pm-amm/sdk`; every run is written to a public ledger at `/api/runs` and summarized with explorer links at `/api/proof`.
- Shows live market cards, perp feeds, scout ledger and a burner-wallet manual trade panel.

## Why it fits the hackathon
- **Perps + prediction markets in one product:** Jupiter Perpetuals supply the reference price; pm-AMM supplies the on-chain binary markets.
- **pm-AMM is core, not mocked:** markets are created, swapped, quoted and settled through the real pm-AMM program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` on devnet.
- **Verifiable:** judges can open the app, inspect `/api/overview`, `/api/proof`, `/api/quote`, `/api/runs`, click Solscan/Solscan links, and place their own burner-wallet trade.
- **Autonomous agent angle:** the scout keeps running server-side and accumulates an auditable trade ledger without custodial wallet popups.

## Links
- Demo (public): https://160aeb484b5985.app.lhr.life
- Demo (org preview): https://basis-terminal--f9ky5ask.preview.devinapps.com
- Repo: https://github.com/Shijas786/basis-terminal
- Demo video: https://github.com/Shijas786/basis-terminal/raw/main/demo/basis-terminal-demo.mp4 (60s screen recording)
- Devnet program: https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet
- Scout wallet: https://solscan.io/address/4tqTPvTJdYtNQrdwhpkBUpzuvgTx2RTuPsTW8msjEQRg?cluster=devnet
- Proof endpoint: https://160aeb484b5985.app.lhr.life/api/proof

## On-chain evidence
- Markets created on pm-AMM devnet, expiry `2026-12-05 21:00 UTC`:
  - SOL above 72: `DqKus5TpLjhy8aYhnWe8RqS4yi73emkxHp1vssNUUvGC` — create tx `4tyTTZ5hAvVF5cN98x7p2bRS23wsfsxqmLVCEqQV5PE6P1KZBQfv377NwoyZaDSTxghKbuub7ngwiE3iKJaqctRM`
  - ETH above 1600: `5KK4RWUcYAZj15EmVwkjH7q4VMAxEEdPwBxiUeESxvSp` — create tx `2TrFArmNwKLc7Xq5YTc4CS3gQdgw17viJvx4n4cCXfzjS7SgRSJZJAsgxZr7aFaQLSxUB8XSHqgFjHYtH53jAy9F`
  - BTC above 59000: `5r7n4GpMJv9RpHCixk343hiPLvuxy6t5R2hj4CCWJ6d5` — create tx `8NAKiAbK7gzxUghEUaqyEndBNd2vniivjw3xAyFiYE9zMuEYNvF3wmePKxKp91P6qrMmtz7wp9rEz7x19AQKyhr`
- Scout swaps (5 runs, 50 mUSDC spent, estimated PnL +3.02 mUSDC at last `/api/proof`):
  - ETH YES 10 mUSDC ×3: `5MvWcU199JaG7LrriG6PutwRquv2NdAnxGTqbaEBk6Xf53aJYBEoaPrvoscbU72Ru3xVy7FnvrLBinuXggGtBeo7`, `29UBys3RP9rx5QMB9MGRd6L5diizec5QGZtjuqA6dXswZ68XzjSvWHXnN85JC2TtbGYWU3JZRLEAmVZ25rP8sNpu`, `3V1UvqDY3WRXMJayotQHzKANG3zGr8qF3vn3a3ytzq46FNv33Zhntwi2j2u9gLZ4eFckGuDUwDAW9ifWUbdacW9Z`
  - SOL NO 10 mUSDC: `Spfk9G186pNdnrbMUXtvEnyW8dfucW1wZEQb2h3C1hEgR6mNQvmmtSWRQ3kZbayuoHwsJj9Y8xxAXyyHPXQRrfM`
  - BTC YES 10 mUSDC: `4c1iBP9wcrE62xFBzfAd7qq4Mf2j4t82HopZByKGBnQbhVKMD6EKGeBAsp6nKdxnmHNFqrR6ReJKG1Reo2yjamNN`
- Manual burner-wallet swap: ETH YES 5 mUSDC from `E3NhTUyMbD2G461BBCRjeAZp5jQ5w1vWf2k5mfZceRfC`: `PmuShhH4NoaYsgdxbt3RiL262ZTiEjAyuifQTxjjF9xbLDVgRQVAq9gtB9qMHNQ2nqESg51ETik36Az4M9Bxh8S`
- Burner funding proof: pm-AMM faucet mUSDC tx `42z5gpUC5WZ2bBnqt5MvrQJpgxEH9w7egh7H5GkZbHJ4BscQaLHS1rjLHfbbWqyKz9ax2wXUza6tKfo8t2hLL6sJ` plus scout SOL drip `4RrbhLgwMgGQMQquS29Ah19QPTPHud6KgrNdHEHUSmvnn4i5qCJSyfANKYhBMBEmP8bYQwAh8E94AWEYPbrB6gqf`.

## Evidence checklist
- [x] Three BASIS markets created on pm-AMM devnet (SOL/ETH/BTC above-strike, expiry Dec 5 21:00 UTC)
- [x] At least one scout swap signature in `/api/runs`
- [x] At least one manual burner-wallet swap signature
- [x] `/api/quote` minOut uses accrual-aware reserves (`server/pm-helpers.js`)
- [x] Demo video shows live tick → edge → transaction → ledger

## Honest limitations
- Devnet only; prices are play-money mUSDC and volatility inputs are approximations, not calibrated options surfaces.
- Jupiter Perpetuals API is read-only here; the scout does not take perp positions.
- Markets resolve manually by the creator after expiry; production would use an oracle adapter and dispute window.
