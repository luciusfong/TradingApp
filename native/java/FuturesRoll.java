package com.zlhng.tradingapp;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The contract calendar from src/lib/futures.ts and the paper fills from rollPosition(). */
final class FuturesRoll {
    private static final String MONTHS = "FGHJKMNQUVXZ";
    private static final Pattern CONTRACT = Pattern.compile("^([A-Z]+)([FGHJKMNQUVXZ])([0-9]{2})(?:\\.([A-Z]+))?$");

    enum Product {
        CL("NYM", MONTHS), ES("CME", "HMUZ"), NQ("CME", "HMUZ"), GC("CMX", "GJMQVZ"),
        HG("CMX", "HKNUZ"), ZN("CBT", "HMUZ"), UB("CBT", "HMUZ");

        final String exchange, months;
        Product(String exchange, String months) { this.exchange = exchange; this.months = months; }
    }

    static Product product(String symbol) {
        for (Product p : Product.values()) if ((p.name() + "=F").equals(symbol)) return p;
        return null;
    }

    static final class Contract {
        final Product product;
        final int year, month;
        final String code, yahoo;
        Contract(Product product, int year, int month) {
            this.product = product;
            this.year = year;
            this.month = month;
            code = String.format(Locale.US, "%s%c%02d", product, MONTHS.charAt(month - 1), year % 100);
            yahoo = code + "." + product.exchange;
        }
    }

    static Contract parse(Product product, String symbol) {
        if (symbol == null) return null;
        Matcher m = CONTRACT.matcher(symbol);
        if (!m.matches() || !m.group(1).equals(product.name())
                || (m.group(4) != null && !m.group(4).equals(product.exchange))) return null;
        return new Contract(product, 2000 + Integer.parseInt(m.group(3)), 1 + MONTHS.indexOf(m.group(2)));
    }

    private static Calendar utc() { return Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.US); }

    private static boolean weekend(Calendar day) {
        int weekday = day.get(Calendar.DAY_OF_WEEK);
        return weekday == Calendar.SATURDAY || weekday == Calendar.SUNDAY;
    }

    static long rollTime(Contract c) {
        Calendar day = utc();
        day.clear();
        if (c.product == Product.ES || c.product == Product.NQ) {
            day.set(c.year, c.month - 1, 1, 14, 0);
            while (day.get(Calendar.DAY_OF_WEEK) != Calendar.FRIDAY) day.add(Calendar.DATE, 1);
            day.add(Calendar.DATE, 6); // Third Friday minus eight days
        } else {
            if (c.product == Product.CL) day.set(c.year, c.month - 2, 25, 14, 0);
            else day.set(c.year, c.month - 1, 0, 14, 0); // Last day before delivery month
            while (weekend(day)) day.add(Calendar.DATE, -1);
            for (int left = c.product == Product.CL ? 8 : 3; left > 0;) {
                day.add(Calendar.DATE, -1);
                if (!weekend(day)) left--;
            }
        }
        return day.getTimeInMillis();
    }

    static Contract front(Product p, long now) {
        Calendar day = utc();
        day.setTimeInMillis(now);
        int year = day.get(Calendar.YEAR), month = day.get(Calendar.MONTH) + 1;
        while (true) {
            if (p.months.indexOf(MONTHS.charAt(month - 1)) >= 0) {
                Contract candidate = new Contract(p, year, month);
                if (rollTime(candidate) > now) return candidate;
            }
            if (++month > 12) { month = 1; year++; }
        }
    }

    interface Prices { Double dated(String yahoo); }
    static final class Result {
        boolean changed;
        final List<String> events = new ArrayList<>();
    }

    /** Mutates only the worker's private snapshot. Both leg prices must be available before booking a roll. */
    static Result run(Strategies.Account a, boolean autoRoll, long now, Prices prices) {
        Result result = new Result();
        Iterator<Map.Entry<String, Strategies.Pos>> positions = a.positions.entrySet().iterator();
        while (positions.hasNext()) {
            Map.Entry<String, Strategies.Pos> entry = positions.next();
            String symbol = entry.getKey();
            Strategies.Pos p = entry.getValue();
            Product product = product(symbol);
            if (!p.future || product == null || p.qty == 0) continue;
            if (p.contract == null || p.contract.isEmpty()) {
                p.contract = front(product, now).yahoo;
                result.changed = true;
                continue;
            }
            Contract held = parse(product, p.contract);
            if (held == null || rollTime(held) > now) continue;
            Double exit = prices.dated(held.yahoo);
            if (!valid(exit)) continue;
            Contract next = front(product, now);
            Double open = autoRoll ? prices.dated(next.yahoo) : null;
            if (autoRoll && !valid(open)) continue;

            Strategies.Trade close = leg(symbol, p, p.qty < 0, exit, now);
            close.pnl = Strategies.cents((exit - p.avgCost) * p.qty * p.mult);
            a.cash = Strategies.cents(a.cash + close.pnl);
            a.realized = Strategies.cents(a.realized + close.pnl);
            a.added.add(0, close);
            String qty = Strategies.jsNum(Math.abs(p.qty));
            if (autoRoll) {
                close.note = "Roll out of " + held.code;
                Strategies.Trade reopen = leg(symbol, p, p.qty > 0, open, now);
                reopen.note = "Roll into " + next.code;
                a.added.add(0, reopen);
                p.contract = next.yahoo;
                p.avgCost = open;
                result.events.add("Rolled " + qty + " " + held.code + " into " + next.code + " ("
                        + Strategies.jsNum(exit) + " → " + Strategies.jsNum(open) + ").");
            } else {
                positions.remove();
                result.events.add("Closed " + qty + " " + held.code + " at " + Strategies.jsNum(exit) + " on its roll date. Auto-roll is off.");
            }
            result.changed = true;
        }
        return result;
    }

    private static boolean valid(Double price) { return price != null && price > 0 && Double.isFinite(price); }

    private static Strategies.Trade leg(String symbol, Strategies.Pos p, boolean buy, double price, long now) {
        Strategies.Trade t = new Strategies.Trade();
        t.symbol = symbol; t.qty = Math.abs(p.qty); t.side = buy ? "buy" : "sell"; t.price = price; t.time = now;
        return t;
    }

    private FuturesRoll() {}
}
