# budgetflow

Zero-based envelope budgeting in your terminal - an open-source replacement for YNAB's core workflow, with no subscription, no account and no cloud.

[![CI](https://github.com/shivang-jindal/budgetflow/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/budgetflow/actions/workflows/ci.yml)

Every dollar gets a job: assign money to envelopes, record spending, import your bank's CSV, and see exactly what is left. The whole budget lives in one JSON file you can read, back up and version yourself.

## Why

- **No subscription.** YNAB is paid; budgetflow is MIT-licensed and runs offline.
- **Local first.** Data is one JSON file under `BUDGETFLOW_HOME`. No account, no sync, no server.
- **Zero runtime dependencies.** Node 24 runs the TypeScript directly - no build step, no `node_modules` needed to use it.

## Requirements

Node.js 24 or newer (it runs `.ts` files natively). Check with `node --version`.

## Install

budgetflow is not published to npm yet - run it from a clone:

```sh
git clone https://github.com/shivang-jindal/budgetflow.git
cd budgetflow
node src/cli.ts --help
```

To get a global `budgetflow` command:

```sh
npm link
budgetflow --help
```

## Quick start

```sh
budgetflow accounts add "Checking" --balance 1200
budgetflow categories add "Groceries" --budget 300
budgetflow spend Groceries 42.17 --note "Weekly shop"
budgetflow list
```

```
Envelopes for 2026-12

Category   Assigned   Spent  Available          Used
Groceries   $300.00  $42.17    $257.83  [#---------]

Ready to assign: $900.00
```

`Assign` moves money into an envelope; `spend` records an outflow from it. Available carries over to the next month, so an unspent envelope keeps its balance and an overspent one starts negative.

```sh
budgetflow assign Groceries 50          # +$50 this month
budgetflow assign Groceries -20         # take $20 back out
budgetflow assign Rent 1200 --month 2026-12
```

## Import a bank statement

```sh
budgetflow import statement.csv --account Checking
# Imported 3 transactions into "Checking", 0 duplicates.

budgetflow import statement.csv --account Checking
# Imported 0 transactions into "Checking", 3 duplicates.
```

Repeat imports are deduped on `(date, amount, normalized description)` per account, so importing the same file twice never doubles your ledger.

Columns are auto-detected from common bank headers (date, description/merchant/payee/memo, amount, or separate debit/credit). Override them when a bank uses unusual names:

```sh
budgetflow import statement.csv --account Checking \
  --date-col "When" --desc-col "Who" --amount-col "How much"
```

Dates understood: `YYYY-MM-DD`, `YYYY/MM/DD` and US-style `MM/DD/YYYY` (also `MM-DD-YYYY`). Add `--day-first` for banks that write `DD/MM/YYYY`. Amounts can be `84.23`, `$1,234.56`, `(84.23)` or `84.23-`.

`--category "Groceries"` tags imported **outflows** with an envelope (created if missing), so statement spending shows up in `list`. Inflows are always left as income.

## Reconcile

```sh
budgetflow reconcile Checking --balance 2415.77
```

```
Checking
  Ledger balance:  $2,415.77
  Statement:       $2,415.77
  Difference:      $0.00 - reconciled.
```

When the numbers disagree it prints the signed difference and exits with code 1:

```
Checking
  Ledger balance:  $2,411.27
  Statement:       $2,400.00
  Difference:      -$11.27 (statement is lower)
```

## Report

```sh
budgetflow report --month 2026-12
```

```
Report for 2026-12

Cash flow (imported bank activity)
  Income             $2,500.00
  Outflows           $1,284.23
  Net                $1,215.77
  Savings rate  48.6%

Envelopes
  Assigned           $1,500.00
  Spent                  $0.00
  Ready to assign $2,200.00

No overspent categories.
```

`--json` prints the same data with integer minor units for scripting. Savings rate is `(income - outflows) / income` for the month, or `n/a` when there was no income.

### HTML dashboard

`--html` renders the same report as one standalone HTML file: summary cards, an
envelope table with usage bars, and overspent categories highlighted. Inline
CSS only - no scripts, no external assets - so it opens offline, can be
emailed, and prints cleanly to PDF.

```sh
budgetflow report --month 2026-12 --html --out report.html
budgetflow report --html            # print the document to stdout
```

`--out` writes the file (and prints a one-line confirmation); `--out -` prints
to stdout. `--json` and `--html` cannot be combined.

## Other commands

| Command | What it does |
| --- | --- |
| `accounts add <name> --balance <amount>` | Create an account with an opening balance |
| `accounts list` | Balances (opening balance + imported transactions) |
| `categories add <name> [--budget <amount>] [--month <YYYY-MM>]` | Create an envelope, optionally assigning money now |
| `categories rename <old> <new>` | Rename an envelope; its assignments and spending stay attached |
| `assign <category> <amount> [--month]` | Add (or subtract) from an envelope's assigned amount |
| `spend <category> <amount> [--note]` | Record an outflow from an envelope |
| `list [--month]` | Envelope table with ASCII usage bars |
| `report [--month] [--json | --html [--out <file>]]` | Income, outflows, overspent envelopes, savings rate (HTML dashboard with `--html`) |
| `reconcile <account> --balance <amount>` | Compare the ledger with a statement |
| `age-of-money` | Age of money and days of buffering |
| `export --csv` / `export --json` | Ledger as CSV, or the whole store as JSON |
| `config [--currency <symbol>] [--code <code>]` | Show or change the currency |
| `encrypt [--yes]` | Encrypt the store file at rest |
| `decrypt [--yes]` | Convert the store file back to plain JSON |

`age-of-money` prints the FIFO age of the dollars you spent, days of buffering (cash on hand / average daily outflow over the recent window), cash on hand and average daily outflow.

Exit codes: `0` success, `1` findings or data errors (for example a reconciliation difference), `2` usage errors.

## Where your data lives

- `BUDGETFLOW_HOME` (default `~/.budgetflow`) holds a single `budgetflow.json`.
- Writes are atomic: temp file, fsync, rename. A crash cannot leave a half-written budget.
- The file carries a `schemaVersion`; a newer file is refused rather than silently mangled.
- A corrupt file is reported and never overwritten - fix it or move it aside.
- Back up with `budgetflow export --json` or by copying the file.

## Encryption at rest

The store is plain JSON by default. Set `NEX_BUDGETFLOW_PASSPHRASE` and it is written AES-256-GCM encrypted instead, with the key derived from the passphrase via scrypt. Reads decrypt transparently; every command works the same.

```sh
export NEX_BUDGETFLOW_PASSPHRASE="a long passphrase"
budgetflow encrypt --yes    # convert the existing file; the original is kept as budgetflow.json.bak
budgetflow list             # reads and writes encrypted data from here on

budgetflow decrypt --yes    # convert back to plain JSON
```

Encrypted files start with a `NEXENC1` header, so they are recognisable and never parsed as JSON. A wrong passphrase or a modified file fails the GCM authentication check and the command errors out - it never falls back to reading the file as plaintext. `encrypt` and `decrypt` ask for confirmation (unless `--yes`), keep the original as `.bak` and never delete or overwrite an existing `.bak`.

Honest limits:

- It protects a stolen file (a backup, a synced folder, a copied disk). It does not protect a compromised machine: while a command runs, the passphrase and the decrypted budget are in memory.
- The passphrase is not stored anywhere. Lose it and the data is gone - there is no recovery.
- File size and modification times are still visible.
- The `.bak` left by `encrypt` holds the plaintext original; delete it once the conversion is verified.
- Exports (`export --json`, `report --html --out`) are written in plaintext by design - they are explicit dumps, not the store.

## Money handling

All amounts are integer minor units (cents) internally - no floating-point drift. Input accepts one or two decimal places; more than two is an error rather than a silent round. Currency symbols and codes around the number are fine; a letter inside the number (`1e3`) is an error instead of being silently dropped. Output uses the configured currency symbol (`config --currency "€" --code EUR`), comma thousands and a dot decimal.

## Limits

budgetflow is deliberately small. It does **not**:

- sync with your bank or categorize transactions automatically - you import CSVs and attach categories yourself;
- merge cash flow and envelopes into one ledger: imported statement rows feed account balances and the report's cash flow, while `spend` entries feed envelopes. Use `import --category` for statement outflows you want in an envelope, and do not record both for the same purchase;
- fuzzy-match duplicates: dedupe is exact on `(date, amount, normalized description)` per account, so two genuinely identical purchases on the same day collapse, and a bank that reformats a description can re-add a row;
- support multiple users or machines on one file - atomic writes prevent torn files, not two concurrent writers;
- encrypt anything by default: the JSON file relies on filesystem permissions unless you set `NEX_BUDGETFLOW_PASSPHRASE` (see above);
- handle multiple currencies or zero-decimal currencies (JPY) - every amount has two minor digits;
- track debts, goals, category deletion or account edits;
- detect whether a bank is day-first - `MM/DD/YYYY` is assumed unless you pass `--day-first`.

## Development

```sh
node --test        # the full suite, no install required
npm install        # only needed for typechecking
npm run typecheck  # tsc --noEmit
```

Source layout: `src/cli.ts` (flags and dispatch), `src/budget.ts` (domain logic), `src/csv.ts` (bank CSV parsing), `src/store.ts` (atomic JSON store, encryption at rest), `src/crypto.ts` (AES-256-GCM + scrypt), `src/passphrase.ts`, `src/money.ts`, `src/dates.ts`, `src/export.ts`, `src/render.ts`. Tests live in `test/` with CSV fixtures under `test/fixtures/`.

## License

MIT - see [LICENSE](LICENSE).
