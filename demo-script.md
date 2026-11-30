# Basis Terminal demo script (60–90s)

1. **Hook (0–8s):** Open https://basis-terminal--f9ky5ask.preview.devinapps.com. Point at the live SOL/ETH/BTC perp prices and the three BASIS market cards. Say: "Prediction markets and perps price the same outcome differently; this scout trades the gap on Solana."
2. **Model (8–20s):** Scroll to a market card. Highlight strike, expiry, pm-AMM YES price, fair probability, and edge. Narrate: "Jupiter perps give the reference price; a lognormal model turns it into a probability; pm-AMM gives the executable price."
3. **Scout proof (20–35s):** Open the Scout ledger. Click the newest run → Solscan devnet tx. Narrate: "Every trade is a real devnet transaction through the pm-AMM program; the ledger is the audit trail."
4. **Manual trade (35–55s):** In Try a trade, pick YES or NO, enter 10 mUSDC, fund burner, execute. Show the signature and refreshed balances. Narrate: "Judges can do the same from the browser with a burner wallet—no seed phrase, no popup."
5. **Verification (55–75s):** Open `/api/overview`, `/api/quote?market=...&direction=usdcToYes&amountUsdc=10`, and `/api/runs` in tabs. Narrate: "The backend exposes the same data the UI uses, so the demo is verifiable end to end."
6. **Close (75–90s):** Back to the app. State limitations honestly: devnet play money, manual resolution, approximated vol. End on the deployed URL and repo.

Record at 1080p, keep Solscan tabs visible for signatures, and do not show any private keys.
