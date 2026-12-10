package com.zlhng.tradingapp;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The paper strategies (conditional orders: limit, stop market, trailing stop limit and
 * trailing stop market; rebalancing within a band) in Java, so the background
 * job can run them while the app is closed. Plain Java with no Android classes.
 *
 * It must match src/lib/paper.ts (applyOrder, breakdown) and src/lib/strategy.ts
 * (checkOrder, trailStop, rebalancePlan, runRules) operation for operation, so both give the same
 * fills to the cent. native/test/StrategyCrossCheck.java checks that against cases
 * written by tests/strategycross.test.ts (npm run test:native).
 */
final class Strategies {
    private Strategies() {}

    static final double MARGIN_LONG = 1, MARGIN_SHORT = 0.5, MARGIN_FUTURE = 0.1;

    static final class Pos {
        double qty, avgCost, mult = 1;
        boolean future;
        String contract;
        Pos(double qty, double avgCost, double mult, boolean future) { this.qty = qty; this.avgCost = avgCost; this.mult = mult; this.future = future; }
    }

    static final class Trade {
        String symbol, side, note;
        double qty, price;
        long time;
        Double pnl;
    }

    static final class Account {
        double start, cash, realized;
        LinkedHashMap<String, Pos> positions = new LinkedHashMap<>();
        List<Trade> added = new ArrayList<>(); // trades made by this run, newest first

        Account copy() {
            Account a = new Account();
            a.start = start; a.cash = cash; a.realized = realized;
            for (Map.Entry<String, Pos> e : positions.entrySet()) {
                Pos p = e.getValue();
                Pos copy = new Pos(p.qty, p.avgCost, p.mult, p.future);
                copy.contract = p.contract;
                a.positions.put(e.getKey(), copy);
            }
            a.added = new ArrayList<>(added);
            return a;
        }
    }

    static final int SKIP = 0, ORDER = 1, REBALANCE = 2;
    static final String LIMIT = "limit", MARKET = "market", TRAIL_LIMIT = "trailLimit", TRAIL_MARKET = "trailMarket";

    static final class Rule {
        String id;
        int kind = SKIP; // SKIP: a kind this job does not run, kept as it is
        boolean on;
        // conditional order
        String symbol, type = LIMIT, group;
        boolean sell, trailPct;
        Integer qty;
        Double price, trail, offset, peak, limit;
        // rebalance
        List<String> symbols = new ArrayList<>();
        List<Double> weights = new ArrayList<>();
        double drift;
        boolean auto;
        Long last;

        Rule copy() {
            Rule r = new Rule();
            r.id = id; r.kind = kind; r.on = on; r.symbol = symbol; r.type = type; r.group = group; r.sell = sell; r.trailPct = trailPct;
            r.qty = qty; r.price = price; r.trail = trail; r.offset = offset; r.peak = peak; r.limit = limit;
            r.symbols = symbols; r.weights = weights; r.drift = drift; r.auto = auto; r.last = last;
            return r;
        }
    }

    static final class Fired {
        int filledOrders;
        String ruleId, text;
        boolean ok;
        long time;
    }

    static final class Result {
        Account account;
        List<Rule> rules;
        List<Fired> fired = new ArrayList<>();
        boolean changed; // a rule's state moved (trailing high or low, a fill), even if nothing filled
    }

    // ---------- Helpers matching JavaScript ----------

    static double cents(double v) { return Math.round(v * 100) / 100.0; }

    /** Number.prototype.toFixed: rounds the exact binary value half up. */
    static String toFixed(double v, int digits) {
        return new BigDecimal(v).setScale(digits, RoundingMode.HALF_UP).toPlainString();
    }

    /** String(number) for the plain prices a user types. */
    static String jsNum(double v) {
        if (v == Math.rint(v) && Math.abs(v) < 1e15) return Long.toString((long) v);
        return BigDecimal.valueOf(v).stripTrailingZeros().toPlainString();
    }

    private static Double priced(Map<String, Double> prices, String s) {
        Double p = prices.get(s);
        return p != null && p > 0 ? p : null;
    }

    // ---------- breakdown() ----------

    static final class Totals { double equity, required, buyingPower; }

    static Totals totals(Account a, Map<String, Double> prices) {
        double equity = a.cash;
        double required = 0;
        for (Map.Entry<String, Pos> e : a.positions.entrySet()) {
            Pos p = e.getValue();
            Double live = priced(prices, e.getKey());
            double price = live != null ? live : p.avgCost;
            boolean shortPos = p.qty < 0;
            double exposure = Math.abs(p.qty) * price * p.mult;
            double pnl = (price - p.avgCost) * p.qty * p.mult;
            equity += p.future ? pnl : p.qty * price;
            required += exposure * (p.future ? MARGIN_FUTURE : shortPos ? MARGIN_SHORT : MARGIN_LONG);
        }
        Totals t = new Totals();
        t.equity = equity;
        t.required = required;
        t.buyingPower = equity - required;
        return t;
    }

    // ---------- applyOrder() ----------

    static Account applyOrder(Account a, String symbol, boolean buy, int qty, double price, long time, Map<String, Double> prices) {
        if (qty <= 0) throw new IllegalArgumentException("Quantity must be a whole number of shares, 1 or more.");
        if (!(price > 0)) throw new IllegalArgumentException("No price available for this symbol.");
        Pos held = a.positions.get(symbol);
        double mult = held != null ? held.mult : 1;
        boolean future = held != null && held.future;
        double old = held == null ? 0 : held.qty;
        double delta = buy ? qty : -qty;
        double nq = old + delta;
        Account next = a.copy();
        Trade trade = new Trade();
        trade.symbol = symbol; trade.side = buy ? "buy" : "sell"; trade.qty = qty; trade.price = price; trade.time = time;
        double cash = a.cash;
        double realized = a.realized;
        double avgCost = price;

        if (old != 0 && Math.signum(old) != Math.signum(delta)) {
            double closed = Math.min(Math.abs(old), Math.abs(delta));
            trade.pnl = cents((price - held.avgCost) * closed * Math.signum(old) * mult);
            realized = cents(realized + trade.pnl);
            if (future) cash = cents(cash + trade.pnl);
            if (Math.abs(delta) <= Math.abs(old)) avgCost = held.avgCost;
        } else if (old != 0) {
            avgCost = (Math.abs(old) * held.avgCost + Math.abs(delta) * price) / Math.abs(nq);
        }
        if (!future) cash = cents(cash - delta * price);
        if (nq == 0) next.positions.remove(symbol);
        else {
            Pos updated = new Pos(nq, avgCost, mult, future);
            updated.contract = held == null ? null : held.contract;
            next.positions.put(symbol, updated);
        }
        next.cash = cash;
        next.realized = realized;
        next.added.add(0, trade);

        Map<String, Double> marks = new LinkedHashMap<>(prices);
        marks.put(symbol, price);
        Totals before = totals(a, marks);
        Totals after = totals(next, marks);
        if (after.required > before.required + 0.005 && after.buyingPower < -0.005) {
            throw new IllegalStateException("Not enough buying power. This order needs $" + toFixed(after.required - before.required, 2)
                    + " of margin and you have $" + toFixed(Math.max(0, before.buyingPower), 2) + " available.");
        }
        return next;
    }

    // ---------- checkOrder() ----------

    static boolean trailing(String type) { return TRAIL_LIMIT.equals(type) || TRAIL_MARKET.equals(type); }

    static double trailStop(Rule r, double peak) {
        double t = r.trail == null ? 0 : r.trail;
        double dist = r.trailPct ? (peak * t) / 100 : t;
        return cents(r.sell ? peak - dist : peak + dist);
    }

    static final class Hit { int qty; double price; String why; }

    /** Updates r's trailing state in place; returns the order to place, or null. */
    static Hit checkOrder(Rule r, Account a, Double price) {
        if (!r.on || price == null || !(price > 0)) return null;
        Pos held = a.positions.get(r.symbol);
        double longQty = held != null && !held.future && held.qty > 0 ? held.qty : 0;
        if (r.sell && longQty == 0) return null;
        boolean hit = false;
        String why = "";
        if (LIMIT.equals(r.type)) {
            hit = r.price != null && (r.sell ? price >= r.price : price <= r.price);
            why = (r.sell ? "rose" : "fell") + " to limit " + (r.price == null ? "null" : jsNum(r.price));
        } else if (MARKET.equals(r.type)) {
            hit = r.price != null && (r.sell ? price <= r.price : price >= r.price);
            why = (r.sell ? "fell" : "rose") + " to stop " + (r.price == null ? "null" : jsNum(r.price));
        } else {
            if (r.limit == null) {
                double peak = r.peak == null ? price : r.sell ? Math.max(r.peak, price) : Math.min(r.peak, price);
                r.peak = peak;
                double stop = trailStop(r, peak);
                boolean triggered = r.sell ? price <= stop : price >= stop;
                double off = r.offset == null ? 0 : r.offset;
                if (triggered && TRAIL_MARKET.equals(r.type)) {
                    hit = true;
                    why = "hit trailing stop " + toFixed(stop, 2);
                } else if (triggered) {
                    r.limit = cents(r.sell ? stop - off : stop + off);
                }
            }
            if (TRAIL_LIMIT.equals(r.type) && r.limit != null) {
                hit = r.sell ? price >= r.limit : price <= r.limit;
                why = "trailing stop triggered, limit " + toFixed(r.limit, 2);
            }
        }
        if (!hit) return null;
        Hit h = new Hit();
        h.qty = r.sell ? (int) Math.min(longQty, r.qty != null ? r.qty : longQty) : (r.qty == null ? 0 : r.qty);
        h.price = price;
        h.why = why;
        return h;
    }

    // ---------- rebalancePlan() ----------

    static final class Order { String symbol; boolean buy; int qty; double price; }
    static final class Plan { List<Order> orders = new ArrayList<>(); double drift; List<String> missing = new ArrayList<>(); }

    static Plan rebalancePlan(Account a, List<String> symbols, List<Double> weights, Map<String, Double> prices) {
        Plan plan = new Plan();
        Totals b = totals(a, prices);
        for (String s : symbols) if (priced(prices, s) == null) plan.missing.add(s);
        double drift = 0;
        for (int i = 0; i < symbols.size(); i++) {
            Pos p = a.positions.get(symbols.get(i));
            Double pr = prices.get(symbols.get(i));
            double price = pr == null ? 0 : pr;
            double value = p != null && !p.future && p.qty > 0 ? p.qty * price : 0;
            double now = b.equity > 0 ? (value / b.equity) * 100 : 0;
            drift = Math.max(drift, Math.abs(now - weights.get(i)));
        }
        plan.drift = drift;
        if (!plan.missing.isEmpty() || b.equity <= 0) return plan;

        List<Order> sells = new ArrayList<>();
        List<Order> buys = new ArrayList<>();
        for (int i = 0; i < symbols.size(); i++) {
            String s = symbols.get(i);
            double price = prices.get(s);
            Pos held = a.positions.get(s);
            double have = held != null && !held.future && held.qty > 0 ? held.qty : 0;
            double want = Math.floor((b.equity * weights.get(i)) / 100 / price);
            if (want < have) sells.add(order(s, false, (int) (have - want), price));
            if (want > have) buys.add(order(s, true, (int) (want - have), price));
        }
        double sold = 0;
        for (Order o : sells) sold += o.qty * o.price;
        double cash = a.cash + sold;
        plan.orders.addAll(sells);
        for (Order o : buys) {
            int qty = (int) Math.min(o.qty, Math.floor(cash / o.price));
            if (qty > 0) {
                plan.orders.add(order(o.symbol, true, qty, o.price));
                cash -= qty * o.price;
            }
        }
        return plan;
    }

    private static Order order(String s, boolean buy, int qty, double price) {
        Order o = new Order();
        o.symbol = s; o.buy = buy; o.qty = qty; o.price = price;
        return o;
    }

    // ---------- runRules() ----------

    /** Symbols the active rules need prices for. */
    static Set<String> symbols(List<Rule> rules) {
        Set<String> out = new LinkedHashSet<>();
        for (Rule r : rules) {
            if (!r.on) continue;
            if (r.kind == ORDER) out.add(r.symbol);
            else if (r.kind == REBALANCE) out.addAll(r.symbols);
        }
        return out;
    }

    static Result run(Account start, List<Rule> rules, Map<String, Double> prices, long now) {
        Result res = new Result();
        Account account = start;
        List<Rule> next = new ArrayList<>();
        for (Rule r : rules) next.add(r.copy());
        res.rules = next;
        for (int i = 0; i < next.size(); i++) {
            Rule r = next.get(i);
            if (r.kind == ORDER) {
                Double peak0 = r.peak, limit0 = r.limit;
                Hit hit = checkOrder(r, account, prices.get(r.symbol));
                if (!java.util.Objects.equals(peak0, r.peak) || !java.util.Objects.equals(limit0, r.limit)) res.changed = true;
                if (hit == null) continue;
                Fired f = new Fired();
                f.ruleId = r.id;
                f.time = now;
                try {
                    account = applyOrder(account, r.symbol, !r.sell, hit.qty, hit.price, now, prices);
                    f.ok = true;
                    f.filledOrders = 1;
                    f.text = (r.sell ? "Sold " : "Bought ") + hit.qty + " " + r.symbol + " at " + toFixed(hit.price, 2) + ": " + hit.why + ".";
                } catch (RuntimeException e) {
                    f.ok = false;
                    f.text = r.symbol + " " + hit.why + ", but the " + (r.sell ? "sale" : "purchase") + " failed: " + e.getMessage();
                }
                // An order fires once; others in its group are cancelled.
                r.on = false;
                if (r.group != null) for (Rule x : next) if (x != r && x.kind == ORDER && r.group.equals(x.group)) x.on = false;
                res.changed = true;
                res.fired.add(f);
            } else if (r.kind == REBALANCE) {
                if (!r.on) continue;
                Plan plan = rebalancePlan(account, r.symbols, r.weights, prices);
                if (!(r.auto && plan.drift >= r.drift)) continue;
                if (!plan.missing.isEmpty()) continue;
                int done = 0;
                for (Order o : plan.orders) {
                    try {
                        account = applyOrder(account, o.symbol, o.buy, o.qty, o.price, now, prices);
                        done++;
                    } catch (RuntimeException ignored) {
                        // the rest still runs
                    }
                }
                r.last = now;
                res.changed = true;
                Fired f = new Fired();
                f.ruleId = r.id;
                f.ok = true;
                f.filledOrders = done;
                f.time = now;
                f.text = done > 0 ? "Rebalanced with " + done + " " + (done == 1 ? "order" : "orders") + " (largest drift was " + toFixed(plan.drift, 1) + " points)."
                        : "Rebalance checked: already on target.";
                res.fired.add(f);
            }
        }
        res.account = account;
        return res;
    }
}
