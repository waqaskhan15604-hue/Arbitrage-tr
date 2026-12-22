# ArbScope Ultra 2.0

A Vercel-ready, scanner-only triangular spot arbitrage research project.

## Deploy
1. Create a new GitHub repository (for example `ArbScope-Ultra-2`).
2. Upload the contents of this ZIP to the repository root (not the ZIP file itself).
3. Import the repository into Vercel and deploy.
4. In Vercel Project Settings → Environment Variables, optionally set:
   - `START_CAPITAL` = `100`
   - `MIN_NET_PROFIT` = `0.50`
5. Redeploy after changing environment variables.

## Run locally
- Install Node.js 20+
- Run `npm install`
- Run `npx vercel dev`

## Important limitations
- Uses CCXT public market metadata and order books; no API keys and no order placement.
- Exchange availability depends on the CCXT version and exchange public API access. An exchange unsupported by the installed CCXT package will be clearly marked unsupported.
- Starts with USD/USDT/USDC-equivalent capital so displayed profit is dollar-denominated; intermediate assets can be any supported spot asset. The scanner caps cycle/book sampling to reduce rate-limit pressure. It is not an exhaustive guarantee that every possible route is checked.
- Public market fee metadata is only an estimate. Replace with your actual account/pair fee tiers before relying on any result.
- Order-book simulation models each leg sequentially from current snapshots; prices can move between legs. A displayed opportunity is not a guaranteed fill or profit.
- This initial version is for research and manual verification only. It does not include automatic trading, withdrawals, or transfer/rebalancing.
- Minimum order amounts, precision, fee currency, market status and exchange-specific rules must be checked before any trade.
