# Midas

US market data, news sentiment, screens and paper trading for Android. No server: everything runs on the phone.

The app was called TradingApp before it was renamed Midas. Its Android application ID and Java package stay `com.zlhng.tradingapp`, so new builds install as updates over the old app and keep its data; changing the ID would make Android treat it as a separate app.

- **Watchlist** (starts empty) with quotes, daily change and a sentiment tape (one bar per recent headline). Futures and the dollar index can be added by broker-style names: `CLmain`, `NQmain`, `UBmain`, `GCmain`, `ESmain`, `USDindex`.
- **Ticker page** with price chart (1D to 1Y) and scored, de-duplicated headlines.
- **Local currency** (Settings, off by default): adds each price and today's change converted to a chosen currency, so the change includes the exchange-rate move. `toLocal` in `src/lib/market.ts`.
- **Screener** with four tabs. Each tab's rules are adjustable filters whose defaults are the published rules; the list shows what matches, with the rest one tap away. Filter definitions in `src/lib/filters.ts`.
  - Macro: liquidity read from bonds and the dollar, cross-asset trends (fast and slow averages, trend filter).
  - Quant: z-score, RSI(2) and momentum signals over the watchlist or 30 large caps.
  - Technical: Minervini trend template for stocks, Turtle-style breakout rule for futures.
  - Fundamental: Lynch PEG plus Buffett-style quality checks, from Finnhub basic financials (needs the free key).
  - Rules in `src/lib/screen.ts` and `src/lib/fundamentals.ts`.
- **Screener alerts** (Settings, off by default): about once an hour an Android background job re-runs the Macro, Quant and Technical screens with your filters and notifies you of matches that were not there on its previous run. See "Native code" below.
- **Market news** with an overall mood score, limited to the last 3 days. Headlines are sorted into categories (`categoryOf` in `src/lib/news.ts`) and rolled up into Filings (SEC filings, FDA approvals, insider, institutional), News (geopolitical, tech, financial, economics), Corporate (M&A, IPOs, private markets, dividends, corporate funds) and Other. Private markets covers private equity and venture capital: funding rounds, buyouts, fund raises.
- **Trading** tab with Paper and Live.
  - Paper starts with $10,000,000. Existing $100,000 paper accounts receive $9,900,000 in additional cash and keep their positions and trades. The account supports long and short positions in stocks and the listed futures, with contract multipliers, simplified margin, and fills at the latest quote. See `src/lib/paper.ts`.
  - For a paper order, start typing in the Ticker field to filter suggestions from your watchlist, positions, common stocks and supported futures. Choose a suggestion or type an unlisted symbol directly. Size it by quantity, by a dollar amount, or by a percentage of the paper account's value (with 1, 2, 5, 10 and 25% shortcuts); the preview shows the whole shares or contracts that covers, their value and their share of the account. Both Buy and Sell refresh the quote before filling. Futures amounts and percentages use the full contract value.
  - Bond ETFs are in the ticker suggestions (paper order, strategy orders, and the watchlist's Add box), each tagged with what it holds: T-bills (SGOV, BIL), short, medium and long-term Treasuries (SHY, IEI, IEF, TLT), all Treasuries (GOVT), inflation-protected (TIP), all US bonds (BND, AGG), investment-grade and high-yield corporates (LQD, VCIT, HYG, JNK), municipal (MUB), emerging markets (EMB) and international (BNDX). Typing a category such as "bond", "treasury" or "high yield" lists every fund in it. They trade like stocks. `BOND_ETFS` in `src/lib/store.ts`.
  - Treasury bonds (Trading tab, below the paper order): buy the latest 2, 3, 5, 7, 10, 20 or 30-year US Treasury, sized by face value (whole $1,000s) or % of portfolio, and sell what you hold. No free source quotes single Treasuries, so each is priced from Yahoo's yield indices (13-week `^IRX`, 5-year `^FVX`, 10-year `^TNX`, 30-year `^TYX`): the yield for its remaining life is read off straight lines between those points and its coupons and principal are discounted at it, twice-yearly compounding. Prices are estimates with no bid/ask spread. The latest issue for a term is dated the most recent 15th, with a coupon set like an auction's (the yield rounded down to 1/8%). The price paid includes interest accrued since the last coupon; coupons are paid into cash every six months and face value at maturity. `src/lib/treasury.ts`. The background strategy job and the widget cannot price them and show them at cost.
  - Paper futures use dated contracts. For example, a CLmain order opens the current WTI contract and fills at that contract’s Yahoo price. With **Auto-roll paper futures** on in Profile, a roll closes the old contract at its own quote and reopens the same number of contracts in the same direction at the new quote. Only the gain or loss on the outgoing position enters realized P/L. With auto-roll off, the position closes on its roll date. A missing contract quote delays the transaction until a later check. Legacy positions without a contract receive the current front contract.
  - Roll checks run when the app opens and every minute while it is open. With **Paper strategies in the background** enabled, Android also checks roughly hourly while the app is closed, even when there are no active strategy rules. Device sleep and network availability can delay execution. The calendar in `src/lib/futures.ts` rolls WTI five weekdays before its calculated last trading day, ES and NQ eight calendar days before expiry, and gold, copper, ZN and UB three weekdays before calculated first notice. The calendar skips weekends and does not account for exchange holidays.
  - Dividends and interest: each stock or fund position is paid its cash dividends (Yahoo's dividend events, credited on the ex-date at the size held then; a short is charged them). Fund distributions count, which is how bond funds such as TLT or BND pass on their coupon income; the account holds no individual bonds, and Treasury futures pay no coupons. Uninvested cash earns the 13-week Treasury bill yield (`^IRX`) daily, actual/365, leaving out short-sale proceeds; cash below that is charged the same rate. Both start from the first check after this update, without back-pay, and are checked about every 30 minutes while the app is open, catching up on the days missed while it was closed. The account shows the running total and the last payments. `payDividends` and `payInterest` in `src/lib/paper.ts`, run by `src/lib/paperUpkeep.ts`.
  - Live is a read-only view of an Interactive Brokers account. It cannot place orders. See "IBKR" below.
  - Strategies (paper only), set up like broker orders on stocks and ETFs, buy or sell: **Limit** (buy at or below, sell at or above a price), **Market (stop)** (once the price reaches a trigger, fill at the quote: a sell stop below the price, a buy stop above it), **Trailing market** (a stop that follows the best price since the order was set, the high for a sell and the low for a buy, by a dollar or percent distance, and fills at the quote when the price comes back to it) and **Trailing limit** (the same, but when the stop is hit it sets a limit a chosen number of dollars beyond the stop and fills only at that limit or better). A sell limit can carry a stop loss; the two cancel each other when one fills. Target-price rules from earlier versions are converted to such a pair. **Rebalance** keeps holdings at target weights: drag each target and the band around it, see each holding's current weight against its band, and the rebalance trades back to target when any holding leaves its band (automatically, or when you tap Rebalance now). Checked every minute while the app is open and, with "Paper strategies in the background" on (Profile), about once an hour while it is closed: the Android job (`native/java/StrategyCheck.java`, rules ported in `Strategies.java` and checked against the TypeScript by `npm run test:native`) works on a copy of the account kept in Capacitor Preferences (`src/lib/mirror.ts`), and the app takes its changes over when it next opens. Fills at the quote at that moment, and trailing stops only see the prices at those checks. `src/lib/strategy.ts`.
- **Profile** tab: sign-in buttons for Google, Microsoft and Apple (placeholders until each provider is registered), the Wise wallet (balances; Withdraw drafts a transfer to a saved bank recipient, Deposit shows the bank details that pay into each balance; the app cannot pay for a transfer, see "Wise" below), then connections, settings and backup.
- **Dividends:** a Dividends news category, the last 12 months of payouts and yield on each stock page, and a minimum-yield filter in the Fundamental screen.
- **Backup** (Settings): saves the watchlist, settings, Screener filters and paper account as a file through Android's share sheet (Google Drive, OneDrive, Gmail and so on) and restores from such a file. Keys and tokens are left out. `src/lib/backup.ts`.
- **Home-screen widget:** one widget with Watchlist, Positions (paper account) and News tabs. Android widgets cannot be swiped sideways, so tabs are tapped. It fetches quotes and headlines itself about every 30 minutes; tap the time to refresh.
- **Sentiment** is scored on the phone with a finance word-and-phrase list (`src/lib/sentiment.ts`).
- Explanations of the screens and financial terms are hidden by default; the Info button (Screener, Trading) or Settings turns them on.

## Data sources

| Data | Source | Key |
|---|---|---|
| Quotes, charts, exchange rates | Yahoo Finance chart endpoint (unofficial) | none |
| Real-time quotes, company news, fundamentals | Finnhub | optional free key, entered in Settings |
| Headlines | Google News RSS | none |
| Live account and positions | IBKR Client Portal Gateway | gateway address, entered in Settings |
| Wise balances, recipients, quotes, draft transfers | Wise API | personal API token, entered in Settings |

## IBKR

Interactive Brokers gives individual accounts no API key. Their Web API is reached through the Client Portal Gateway, a Java program you download from IBKR, run on a computer and log in to in a browser on that computer. IBKR requires a fresh login about once a day, and an idle session times out after a few minutes; the app pings the gateway while the Live tab is in use.

The Settings field takes the address of that gateway, and "Test connection" checks it. Two things stand between a phone and the gateway:

- The gateway ships with a self-signed certificate, which Android rejects, and the app only makes HTTPS requests.
- IBKR's documentation says API calls are to be made on the machine where the gateway was logged in.

So the phone needs an HTTPS address with a trusted certificate that lives on that computer and forwards to the gateway (`https://localhost:5000`), for example Tailscale Serve or a reverse proxy with a real certificate. This path has not been tested against a real gateway yet. The code is `src/lib/ibkr.ts`: it calls `/tickle`, `/portfolio/accounts`, `/portfolio/{account}/summary` and `/portfolio/{account}/positions/{page}`, all read-only.

## Wise

The Wise wallet (Profile tab) works with a personal API token, created in Wise under Settings, Integrations and tools, API tokens. The code is `src/lib/wise.ts`.

What it does: lists profiles, balances and saved recipients, asks Wise for a quote, creates the transfer (which Wise holds as "waiting for payment"), lists such drafts and cancels one. What it cannot do: pay for a transfer. `wise.ts` contains no funding call, so money moves only when you open Wise and pay for the draft there; Wise cancels drafts left unpaid. New recipients are added in Wise, not in the app, and routes that need extra details (a transfer purpose, for instance) have to be made in Wise.

The token is checked with Wise before it is stored. It is kept in Capacitor Preferences, apart from the settings, so it is never in a backup file, and `native/res/xml/backup_rules.xml` and `data_extraction_rules.xml` keep that store out of Android's cloud backup and phone-to-phone transfer. It is still a credential stored on the phone by a debug build: treat it like a password and revoke it in Wise if the phone is lost. "Test mode" in Settings points the app at Wise's sandbox (`api.wise-sandbox.com`) for trying the flow with a sandbox token.

None of this has been run against Wise yet; it follows Wise's API reference and is exercised in tests and in the browser against a mock.

## Native code

The Android project is generated in CI by Capacitor (`npx cap add android`); it is not committed. The app's own native code lives in `native/` and is copied into the generated project, and registered in its manifest, by `scripts/add-native.mjs`:

- `TradingWidget` and the `*Page` classes: the home-screen widget.
- `ScreenerJob`, `ScreenerCheck`: the hourly alert job. It reads the symbols and filters the app mirrors into Capacitor Preferences (`alertConfig` in `src/lib/native.ts`).
- `Screens.java`: the Screener's rules again, in Java, because the job runs without the web app. `tests/crosscheck.test.ts` writes `native/test/fixture.txt` (generated prices, filters and the alert keys the TypeScript rules produce) and `native/test/CrossCheck.java` checks that the Java rules produce the same keys. If you change a rule, regenerate the fixture with `UPDATE_FIXTURE=1 npm test` and bring `Screens.java` in line.

## Get the APK

Every push to `main` runs **Build APK** in GitHub Actions and publishes the result under **Releases**. Open the latest release on your phone, download the `.apk`, and allow your browser to install apps when Android asks.

## Develop

```
npm install
npm test             # rules, parsers, paper account, filters
npm run test:native  # Java alert rules against the TypeScript ones (needs a JDK)
npm run dev          # browser UI with Yahoo quotes and charts through the local dev server
```

## Signing key

CI builds a release APK signed with a private key that is kept only in GitHub secrets, never in the repository, so nobody else can sign an app that installs over yours. Android installs an update only when it is signed with the same key, so keep a safe copy of the keystore and its passwords: if they are lost, the next build cannot update the installed app.

Repository secrets (Settings, Secrets and variables, Actions):

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the keystore file, base64-encoded on one line (`base64 -w0 release.jks`) |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_KEY_ALIAS` | the key's alias |
| `ANDROID_KEY_PASSWORD` | the key's password |

A new keystore can be made with `keytool -genkeypair -v -keystore release.jks -alias midas -keyalg RSA -keysize 4096 -validity 10000`. `scripts/add-signing.mjs` adds the signing setup to the generated Android project; pull requests are built and signed the same way but not published.

Builds up to 0.1.20 were signed with a key that was published in this repository's history. Their key differs from the current one, so updating from one of them needs the app uninstalled once (export a backup from Settings first).
