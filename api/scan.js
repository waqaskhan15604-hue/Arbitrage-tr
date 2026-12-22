import ccxt from "ccxt";

const EXCHANGES = ["binance", "mexc", "bitget", "okx", "weex"];
const CAPITAL = Math.min(1000, Math.max(5, Number(process.env.START_CAPITAL || 100)));
const DEFAULT_MIN_PROFIT = Math.max(0, Number(process.env.MIN_NET_PROFIT || 0.50));
const MAX_CYCLES = 350;
const START_ASSETS = new Set(["USDT", "USDC", "USD"]);
const MAX_BOOKS = 90;

function feeRate(market, exchange) {
  // CCXT market taker fee is the best public estimate available; user-specific
  // discounts and pair-specific fee tiers may differ.
  const fee = Number(market?.taker);
  if (Number.isFinite(fee) && fee >= 0 && fee < 0.02) return fee;
  const defaults = { binance: 0.001, mexc: 0.001, bitget: 0.001, okx: 0.001, weex: 0.001 };
  return defaults[exchange] ?? 0.001;
}

function buildCycles(markets) {
  const edges = new Map();
  const add = (from, to, symbol) => {
    if (!edges.has(from)) edges.set(from, []);
    edges.get(from).push({ from, to, symbol });
  };
  for (const m of markets) {
    if (!m.active || !m.spot || !m.base || !m.quote || !m.symbol) continue;
    if (m.base === m.quote) continue;
    add(m.quote, m.base, m.symbol); // quote spent, receive base
    add(m.base, m.quote, m.symbol); // base sold, receive quote
  }
  const cycles = [];
  for (const [a, firstEdges] of edges) {
    if (!START_ASSETS.has(a)) continue; // capital and P&L are USD-denominated
    for (const e1 of firstEdges) {
      if (e1.to === a) continue;
      for (const e2 of (edges.get(e1.to) || [])) {
        if (e2.to === a || e2.to === e1.to) continue;
        for (const e3 of (edges.get(e2.to) || [])) {
          if (e3.to !== a) continue;
          const syms = [e1.symbol, e2.symbol, e3.symbol];
          if (new Set(syms).size !== 3) continue;
          cycles.push({ start: a, legs: [e1, e2, e3] });
          if (cycles.length >= MAX_CYCLES) return cycles;
        }
      }
    }
  }
  return cycles;
}

function consumeBook(amount, levels, side) {
  // side=asks: spend quote to buy base; side=bids: sell base for quote.
  let remaining = amount, received = 0;
  if (side === "asks") {
    for (const [p0, q0] of levels || []) {
      const p = Number(p0), q = Number(q0);
      if (!(p > 0 && q > 0)) continue;
      const spend = Math.min(remaining, p * q);
      received += spend / p;
      remaining -= spend;
      if (remaining <= 1e-10) break;
    }
    return remaining <= Math.max(1e-8, amount * 1e-7) ? received : null;
  } else {
    for (const [p0, q0] of levels || []) {
      const p = Number(p0), q = Number(q0);
      if (!(p > 0 && q > 0)) continue;
      const sold = Math.min(remaining, q);
      received += sold * p;
      remaining -= sold;
      if (remaining <= 1e-10) break;
    }
    return remaining <= Math.max(1e-8, amount * 1e-7) ? received : null;
  }
}

async function simulate(exchange, cycle, markets, books, startAmount) {
  let amount = startAmount;
  const steps = [];
  for (const leg of cycle.legs) {
    const market = markets[leg.symbol];
    const book = books[leg.symbol];
    if (!market || !book) return null;
    const buying = leg.from === market.quote && leg.to === market.base;
    const raw = buying
      ? consumeBook(amount, book.asks, "asks")
      : consumeBook(amount, book.bids, "bids");
    if (raw === null || !Number.isFinite(raw)) return null;
    const fee = feeRate(market, exchange.id);
    amount = raw * (1 - fee);
    steps.push({
      pair: leg.symbol,
      action: buying ? `BUY ${leg.to}` : `SELL ${leg.from}`,
      input: Number(steps.length === 0 ? startAmount : steps[steps.length - 1].output).toFixed(8),
      output: amount,
      feeRate: fee
    });
  }
  return { final: amount, steps };
}

async function scanExchange(id, minProfit) {
  const Ctor = ccxt[id];
  if (!Ctor) return { exchange: id, status: "unsupported", reason: "Exchange is not available in this CCXT build.", opportunities: [], markets: 0 };
  const ex = new Ctor({ enableRateLimit: true, timeout: 18000 });
  try {
    const all = await ex.loadMarkets();
    const markets = Object.values(all).filter(m => m && m.active !== false && m.spot && m.base && m.quote);
    const cycles = buildCycles(markets);
    // Prioritize cycles that begin and end in common quote assets, then cap
    // book requests to avoid hammering public exchange APIs.
    const preferred = new Set(["USDT", "USDC", "BTC", "ETH", "USD"]);
    cycles.sort((x, y) => Number(preferred.has(y.start)) - Number(preferred.has(x.start)));
    const candidates = cycles.slice(0, MAX_BOOKS);
    const symbols = [...new Set(candidates.flatMap(c => c.legs.map(l => l.symbol)))];
    const books = {};
    await Promise.all(symbols.map(async symbol => {
      try { books[symbol] = await ex.fetchOrderBook(symbol, 20); } catch {}
    }));
    const marketMap = Object.fromEntries(markets.map(m => [m.symbol, m]));
    const results = [];
    for (const cycle of candidates) {
      const sim = await simulate(ex, cycle, marketMap, books, CAPITAL);
      if (!sim) continue;
      const profit = sim.final - CAPITAL;
      if (profit >= minProfit) {
        results.push({
          exchange: id.toUpperCase(),
          startAsset: cycle.start,
          route: [cycle.start, ...cycle.legs.map(l => l.to)].join(" → "),
          pairs: cycle.legs.map(l => l.symbol),
          startingAmount: CAPITAL,
          finalAmount: sim.final,
          profitUsd: profit,
          profitPct: profit / CAPITAL * 100,
          steps: sim.steps
        });
      }
    }
    results.sort((a, b) => b.profitUsd - a.profitUsd);
    return { exchange: id, status: "ok", markets: markets.length, cyclesFound: cycles.length, booksLoaded: Object.keys(books).length, opportunities: results.slice(0, 30) };
  } catch (e) {
    return { exchange: id, status: "error", reason: String(e.message || e).slice(0, 220), opportunities: [] };
  } finally {
    try { await ex.close(); } catch {}
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });
  const requestedMin = Number(req.query?.min);
  const minProfit = Number.isFinite(requestedMin) && requestedMin >= 0 ? requestedMin : DEFAULT_MIN_PROFIT;
  const settled = await Promise.all(EXCHANGES.map(id => scanExchange(id, minProfit)));
  const opportunities = settled.flatMap(x => x.opportunities || []).sort((a,b) => b.profitUsd-a.profitUsd);
  return res.status(200).json({
    generatedAt: new Date().toISOString(),
    capitalUsd: CAPITAL,
    minNetProfitUsd: minProfit,
    exchanges: settled,
    opportunities,
    note: "Public order books and CCXT fee estimates only. Verify account fees, precision, minimum sizes and live fills before trading."
  });
}
