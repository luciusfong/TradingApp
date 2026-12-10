package com.zlhng.tradingapp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Runs the paper strategies (sell at a target price, rebalance) while the app is closed.
 *
 * The app keeps a copy of the paper account, the rules and the activity log in
 * Capacitor Preferences under "strategy.state" (src/lib/mirror.ts), with a revision
 * number. This job, started by ScreenerJob about once an hour, prices what the rules
 * need, runs them with Strategies.java, and if anything fills writes the new state back
 * with the next revision and from = "bg". The app adopts it the next time it opens.
 * While the app is on screen the job does nothing: the app runs the rules itself.
 */
final class StrategyCheck {
    static final String KEY = "strategy.state";
    private static final String STORE = "CapacitorStorage";
    private static final String CHANNEL = "strategies";
    private static final Object LOCK = new Object();
    private static volatile boolean foreground;

    private StrategyCheck() {}

    private static JSONObject state(Context c) {
        try {
            String raw = c.getSharedPreferences(STORE, Context.MODE_PRIVATE).getString(KEY, null);
            return raw == null ? null : new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    static boolean enabled(Context c) {
        return enabled(state(c));
    }

    private static boolean enabled(JSONObject st) {
        if (st == null || !st.optBoolean("bg", true)) return false;
        JSONArray rules = st.optJSONArray("rules");
        for (int i = 0; rules != null && i < rules.length(); i++) {
            JSONObject r = rules.optJSONObject(i);
            if (r != null && r.optBoolean("on", false)) return true;
        }
        JSONObject paper = st.optJSONObject("paper");
        JSONObject positions = paper == null ? null : paper.optJSONObject("positions");
        if (st.has("autoRoll") && positions != null) {
            for (Iterator<String> keys = positions.keys(); keys.hasNext();) {
                String symbol = keys.next();
                JSONObject held = positions.optJSONObject(symbol);
                if (held != null && held.optBoolean("future") && held.optDouble("qty", 0) != 0
                        && FuturesRoll.product(symbol) != null) return true;
            }
        }
        return false;
    }

    static void setForeground(boolean fg) {
        foreground = fg;
    }

    static void run(Context c) {
        synchronized (LOCK) {
            try {
                check(c);
            } catch (Exception ignored) {
                // try again on the next run
            }
        }
    }

    private static Double optNum(JSONObject o, String k) {
        return o.isNull(k) || !o.has(k) ? null : o.optDouble(k);
    }

    private static void check(Context c) throws Exception {
        JSONObject st = state(c);
        if (foreground || !enabled(st)) return;
        long rev = st.optLong("rev", 0);
        JSONObject paper = st.optJSONObject("paper");
        JSONArray rulesJson = st.optJSONArray("rules");
        if (paper == null || rulesJson == null) return;

        Strategies.Account acct = new Strategies.Account();
        PaperCapital.upgrade(paper);
        acct.start = paper.optDouble("start", PaperCapital.START_CASH);
        acct.cash = paper.optDouble("cash", 0);
        acct.realized = paper.optDouble("realized", 0);
        JSONObject pos = paper.optJSONObject("positions");
        if (pos != null) {
            Iterator<String> keys = pos.keys();
            while (keys.hasNext()) {
                String s = keys.next();
                JSONObject p = pos.getJSONObject(s);
                Strategies.Pos held = new Strategies.Pos(p.getDouble("qty"), p.getDouble("avgCost"), p.optDouble("mult", 1), p.optBoolean("future", false));
                if (!p.isNull("contract")) held.contract = p.getString("contract");
                acct.positions.put(s, held);
            }
        }
        List<Strategies.Rule> rules = new ArrayList<>();
        for (int i = 0; i < rulesJson.length(); i++) {
            JSONObject j = rulesJson.getJSONObject(i);
            Strategies.Rule r = new Strategies.Rule();
            r.id = j.optString("id");
            r.on = j.optBoolean("on", false);
            String kind = j.optString("kind");
            if ("order".equals(kind)) {
                r.kind = Strategies.ORDER;
                r.symbol = j.optString("symbol");
                r.sell = "sell".equals(j.optString("side"));
                r.type = j.optString("type", Strategies.LIMIT);
                Double q = optNum(j, "qty");
                r.qty = q == null ? null : q.intValue();
                r.price = optNum(j, "price");
                r.trail = optNum(j, "trail");
                r.trailPct = j.optBoolean("trailPct", false);
                r.offset = optNum(j, "offset");
                r.peak = optNum(j, "peak");
                r.limit = optNum(j, "limit");
                r.group = j.has("group") && !j.isNull("group") ? j.optString("group") : null;
            } else if ("rebalance".equals(kind)) {
                r.kind = Strategies.REBALANCE;
                r.drift = j.optDouble("drift", 5);
                r.auto = j.optBoolean("auto", false);
                r.last = j.has("last") && !j.isNull("last") ? j.optLong("last") : null;
                JSONArray t = j.optJSONArray("targets");
                for (int k = 0; t != null && k < t.length(); k++) {
                    JSONObject x = t.getJSONObject(k);
                    r.symbols.add(x.optString("symbol"));
                    r.weights.add(x.optDouble("weight", 0));
                }
            }
            // Rules saved by an older app version (kind "price") are left for the app to convert.
            rules.add(r);
        }

        // Price what the rules need, and the other holdings for the margin check.
        // Futures held in a dated contract (src/lib/futures.ts) are priced from that contract.
        long now = System.currentTimeMillis();
        Map<String, Double> dated = new LinkedHashMap<>();
        FuturesRoll.Prices datedPrices = symbol -> {
            if (!dated.containsKey(symbol)) dated.put(symbol, price(symbol, true));
            return dated.get(symbol);
        };
        FuturesRoll.Result upkeep = st.has("autoRoll") ? FuturesRoll.run(acct, st.getBoolean("autoRoll"), now, datedPrices) : new FuturesRoll.Result();
        List<String> want = new ArrayList<>(Strategies.symbols(rules));
        if (!want.isEmpty()) for (String s : acct.positions.keySet()) if (!want.contains(s)) want.add(s);
        Map<String, Double> prices = new LinkedHashMap<>();
        for (String s : want) {
            Strategies.Pos held = acct.positions.get(s);
            Double p = held != null && held.future && held.contract != null
                    ? datedPrices.dated(held.contract) : price(s, false);
            if (p != null) prices.put(s, p);
        }
        if (prices.isEmpty() && !upkeep.changed) return;
        Strategies.Result res = Strategies.run(acct, rules, prices, now);
        if (!upkeep.changed && !res.changed && res.fired.isEmpty()) return;

        // The app may have opened, or changed the rules, while prices were loading.
        JSONObject latest = state(c);
        if (foreground || latest == null || latest.optLong("rev", -1) != rev || !latest.optBoolean("bg", true)
                || !latest.optString("autoRoll").equals(st.optString("autoRoll"))) return;

        // Write back: account, trades, rule states, activity log.
        JSONObject positions = new JSONObject();
        for (Map.Entry<String, Strategies.Pos> e : res.account.positions.entrySet()) {
            Strategies.Pos p = e.getValue();
            JSONObject was = pos == null ? null : pos.optJSONObject(e.getKey());
            JSONObject o = new JSONObject().put("qty", p.qty).put("avgCost", p.avgCost);
            if (p.mult != 1) o.put("mult", p.mult);
            if (p.future) o.put("future", true);
            boolean same = was != null && Math.signum(was.optDouble("qty", 0)) == Math.signum(p.qty);
            if (p.contract != null) o.put("contract", p.contract);
            if (same && was.has("since")) o.put("since", was.getLong("since"));
            if (!same) o.put("since", now);
            positions.put(e.getKey(), o);
        }
        JSONArray trades = new JSONArray();
        for (Strategies.Trade t : res.account.added) {
            if (trades.length() >= 100) break;
            JSONObject o = new JSONObject().put("symbol", t.symbol).put("side", t.side).put("qty", t.qty).put("price", t.price).put("time", t.time);
            if (t.pnl != null) o.put("pnl", t.pnl);
            if (t.note != null) o.put("note", t.note);
            trades.put(o);
        }
        JSONArray oldTrades = paper.optJSONArray("trades");
        for (int i = 0; oldTrades != null && i < oldTrades.length() && trades.length() < 100; i++) trades.put(oldTrades.get(i));
        paper.put("cash", res.account.cash).put("realized", res.account.realized).put("positions", positions).put("trades", trades);

        for (int i = 0; i < rulesJson.length(); i++) {
            JSONObject j = rulesJson.getJSONObject(i);
            Strategies.Rule r = res.rules.get(i);
            if (r.kind == Strategies.SKIP) continue;
            j.put("on", r.on);
            if (r.kind == Strategies.REBALANCE && r.last != null) j.put("last", r.last);
            if (r.kind == Strategies.ORDER) {
                if (r.peak != null) j.put("peak", r.peak);
                if (r.limit != null) j.put("limit", r.limit);
            }
        }
        JSONArray log = new JSONArray();
        List<String> lines = new ArrayList<>();
        for (Strategies.Fired f : res.fired) {
            log.put(new JSONObject().put("ruleId", f.ruleId).put("text", f.text).put("time", f.time).put("ok", f.ok).put("bg", true));
            if (f.filledOrders > 0) lines.add(f.text);
        }
        for (String event : upkeep.events) {
            log.put(new JSONObject().put("ruleId", "upkeep").put("text", event).put("time", now).put("ok", true).put("bg", true));
            lines.add(event);
        }
        JSONArray oldLog = st.optJSONArray("log");
        for (int i = 0; oldLog != null && i < oldLog.length() && log.length() < 30; i++) log.put(oldLog.get(i));

        st.put("paper", paper).put("rules", rulesJson).put("log", log).put("rev", rev + 1).put("from", "bg");
        boolean saved = c.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit()
                .putString(KEY, st.toString())
                .putString("widget.paper", widgetPaper(c, res.account, positions))
                .commit();
        if (!saved) return;
        if (!lines.isEmpty()) notify(c, lines);
        TradingWidget.renderAll(c);
    }

    private static Double price(String symbol, boolean datedContract) {
        try {
            double p = WidgetData.quote(symbol, datedContract).getDouble("p");
            return p > 0 && Double.isFinite(p) ? p : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** Same shape as widgetPaper() in src/lib/native.ts, keeping the labels the app gave each symbol. */
    private static String widgetPaper(Context c, Strategies.Account a, JSONObject saved) throws Exception {
        Map<String, String> labels = new LinkedHashMap<>();
        JSONObject old = WidgetData.paper(c);
        JSONArray op = old == null ? null : old.optJSONArray("positions");
        for (int i = 0; op != null && i < op.length(); i++) {
            JSONObject o = op.optJSONObject(i);
            if (o != null) labels.put(o.optString("s"), o.optString("l"));
        }
        JSONArray list = new JSONArray();
        for (Map.Entry<String, Strategies.Pos> e : a.positions.entrySet()) {
            Strategies.Pos p = e.getValue();
            String l = labels.get(e.getKey());
            JSONObject w = new JSONObject().put("s", e.getKey()).put("l", l == null || l.isEmpty() ? e.getKey() : l)
                    .put("q", p.qty).put("c", p.avgCost).put("m", p.mult).put("f", p.future);
            JSONObject sp = saved.optJSONObject(e.getKey());
            if (sp != null && sp.has("contract")) w.put("y", sp.getString("contract"));
            list.put(w);
        }
        return new JSONObject().put("cash", a.cash).put("start", a.start).put("positions", list).toString();
    }

    private static void notify(Context c, List<String> lines) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || (Build.VERSION.SDK_INT >= 24 && !nm.areNotificationsEnabled())) return;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Paper strategies", NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription("Target-price sales and rebalances made in the paper account");
            nm.createNotificationChannel(channel);
        }
        StringBuilder all = new StringBuilder();
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) all.append('\n');
            all.append(lines.get(i));
        }
        Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP).putExtra("tab", "trading");
        PendingIntent tap = PendingIntent.getActivity(c, 8, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CHANNEL) : new Notification.Builder(c);
        b.setSmallIcon(R.drawable.ic_stat_screener)
                .setContentTitle(lines.size() == 1 ? "Paper strategy acted" : lines.size() + " paper strategies acted")
                .setContentText(lines.get(0))
                .setStyle(new Notification.BigTextStyle().bigText(all.toString()))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .setShowWhen(true);
        nm.notify((int) (System.currentTimeMillis() / 1000L % 1_000_000_000L) + 1, b.build());
    }
}
