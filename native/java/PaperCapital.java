package com.zlhng.tradingapp;

import org.json.JSONException;
import org.json.JSONObject;

final class PaperCapital {
    static final int START_CASH = 10_000_000;

    private PaperCapital() {}

    // Both saved native copies contain start and cash. Match loadPaper() even if
    // a widget or background job runs before the updated app first opens.
    static JSONObject upgrade(JSONObject account) throws JSONException {
        if (account.optDouble("start") == 100_000) {
            account.put("cash", account.getDouble("cash") + (START_CASH - 100_000));
            account.put("start", START_CASH);
        }
        return account;
    }
}
