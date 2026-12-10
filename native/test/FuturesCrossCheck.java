package com.zlhng.tradingapp;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** Checks the native calendar against the TypeScript calendar, plus the worker's roll and close decisions. */
public final class FuturesCrossCheck {
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in));
        int count = 0;
        for (String row; (row = input.readLine()) != null; count++) {
            String[] fields = row.split(" ");
            FuturesRoll.Product product = FuturesRoll.product(fields[0] + "=F");
            long time = Long.parseLong(fields[2]);
            check(time == FuturesRoll.rollTime(FuturesRoll.parse(product, fields[1])), "roll time " + row);
            check(fields[3].equals(FuturesRoll.front(product, time - 1).yahoo), "before " + row);
            check(fields[4].equals(FuturesRoll.front(product, time).yahoo), "at " + row);
        }
        check(count == 7 * 12 * 10, "missing TypeScript calendar cases");
        for (int qty : new int[]{2, -2}) {
            checkFills(qty, true);
            checkFills(qty, false);
        }
        System.out.println("Futures: " + count + " TypeScript calendar boundaries and long/short roll, close and retry cases passed");
    }

    private static void checkFills(int qty, boolean autoRoll) {
        String symbol = "CL=F", from = "CLF27.NYM", to = "CLG27.NYM";
        long now = FuturesRoll.rollTime(FuturesRoll.parse(FuturesRoll.Product.CL, from));
        Strategies.Account a = new Strategies.Account();
        a.cash = a.start = 100_000;
        Strategies.Pos p = new Strategies.Pos(qty, 70, 1000, true);
        a.positions.put(symbol, p);
        Map<String, Double> quotes = new HashMap<>();
        FuturesRoll.Result baseline = FuturesRoll.run(a, autoRoll, now - 1, quotes::get);
        check(baseline.changed && baseline.events.isEmpty() && from.equals(p.contract) && a.added.isEmpty(), "legacy adoption");
        check(!FuturesRoll.run(a, autoRoll, now - 1, quotes::get).changed, "too early");
        quotes.put(symbol, 123d);
        quotes.put(to, 75d);
        check(!FuturesRoll.run(a, autoRoll, now, quotes::get).changed, "missing outgoing contract");
        quotes.put(from, 72d);
        if (autoRoll) {
            quotes.put(to, Double.NaN);
            check(!FuturesRoll.run(a, true, now, quotes::get).changed && a.added.isEmpty() && a.cash == a.start, "invalid incoming contract");
            quotes.put(to, 75d);
        } else quotes.remove(to);
        FuturesRoll.Result result = FuturesRoll.run(a, autoRoll, now, quotes::get);
        check(result.changed && result.events.size() == 1 && a.added.size() == (autoRoll ? 2 : 1), "fills");
        check(a.cash == a.start + qty * 2000 && a.realized == qty * 2000, "realized cash and P/L");
        Strategies.Trade out = a.added.get(autoRoll ? 1 : 0);
        check(out.price == 72 && out.qty == Math.abs(qty) && out.pnl == qty * 2000 && out.side.equals(qty > 0 ? "sell" : "buy"), "close");
        if (autoRoll) {
            Strategies.Trade in = a.added.get(0);
            check(p.qty == qty && p.avgCost == 75 && to.equals(p.contract)
                    && in.side.equals(qty > 0 ? "buy" : "sell") && in.price == 75 && in.qty == Math.abs(qty)
                    && "Roll into CLG27".equals(in.note) && "Roll out of CLF27".equals(out.note), "new contract and paired fills");
            Strategies.Rule rule = new Strategies.Rule();
            rule.kind = Strategies.REBALANCE;
            rule.on = rule.auto = true;
            rule.drift = 1;
            rule.symbols.add("AAPL"); rule.weights.add(10d);
            Strategies.Result r = Strategies.run(a, Collections.singletonList(rule), Collections.singletonMap("AAPL", 25d), now);
            check(r.account.added.size() == 3 && r.fired.get(0).filledOrders == 1 && to.equals(r.account.positions.get(symbol).contract),
                    "same-run rebalance preserves paired trades and new contract");
        } else check(!a.positions.containsKey(symbol), "closed at roll date");
        check(!FuturesRoll.run(a, autoRoll, now, quotes::get).changed, "idempotent retry");
    }
}
