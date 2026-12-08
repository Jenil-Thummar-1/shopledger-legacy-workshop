# Working on ShopLedger

ShopLedger is an internal retail and wholesale billing app. Operators place orders, track stock, print GST invoices, and record customer credit (Khata) and payments. The backend uses Node.js, CommonJS, Express 4, and `body-parser`. Express serves the HTML, CSS, and vanilla JavaScript frontend. The browser calls the API with `XMLHttpRequest`. Business data lives in a single JSON file.

## Module map

| Files | Responsibility |
| --- | --- |
| `server.js` | Serves `public/`, mounts the four routers under `/api`, and serves printable invoices at `/orders/:id/invoice`. |
| `public/index.html`, `public/css/style.css`, `public/js/app.js` | Page structure, styling, and browser logic for the cart, order history, Khata, and audit views. |
| `routes/products.js`, `routes/orders.js` | Product and coupon listings. The orders router coordinates checkout, history, lookup, and cancellation. |
| `routes/customers.js`, `routes/reports.js` | Customer accounts and settlements. The reports router handles the dashboard, GST reconciliation, cart preview, and admin export. |
| `lib/pricing.js`, `lib/coupons.js`, `lib/tax.js` | Checkout totals, coupon rules, and GST rates and splits. |
| `lib/invoice.js`, `lib/reports.js` | Printable invoices calculate their own figures. Reports compare those figures with saved order totals and build the dashboard. |
| `lib/inventory.js`, `lib/orders.js` | Stock checks and adjustments, order creation, history filters, sorting, and cancellation. |
| `lib/ledger.js`, `lib/dates.js` | Customer balances, credit charges, reversals, and settlements. Date helpers format local dates and normalize filter inputs. |
| `config.js`, `lib/store.js`, `data/db.json` | Configuration holds shop settings, GST slabs, inventory defaults, and coupons. The store reads and rewrites the JSON database synchronously and maintains its audit log. |

## Commands

- `npm start` runs `node server.js` and starts the Express server.
- `npm test` prints `Error: no test specified` and exits with status 1.
- `node --test` runs the full suite. To run one file, use `node --test test/inventory.test.js` for inventory, checkout, and cancellation cases or `node --test test/inventory.regression.test.js` for the original Ticket 2 regressions.

## Ticket workflow

1. **CP3 — Characterize current behavior.** Write tests for what the code does today. Include `CURRENT BEHAVIOUR` in the name of each test that documents incorrect behavior. All characterization tests must pass. Do not fix bugs during CP3.
2. Use Node's built-in `node:test` and `node:assert/strict`. Name new tests `*.test.js`. Give each test fresh synthetic in-memory data. Pass product arrays or database objects directly to library functions. For route tests, stub both `store.read` and `store.write` before invoking a handler. **Never run tests against the real `data/db.json`, including for reads or fixture copies.**
3. **CP4 — Reproduce the selected ticket** in a temporary project copy using synthetic data. Leave the original `data/db.json` unchanged. Write a regression test for the correct behavior, run it with `node --test <path-to-test-file>`, and demonstrate that it fails for the expected reason before implementing the fix.
4. Make the smallest correct fix in modules directly related to the ticket. Preserve unrelated behavior and add no dependencies. Confirm the regression test now passes. Update only the characterization tests affected by the fix and explain in the pull request which tests changed and why.
5. Before opening the pull request, run all tests from the repository root with `node --test`. Review `git status --short`, the staged and unstaged diffs, and any new test files.
6. Keep credentials and personal information out of fixtures, logs, diffs, and pull requests. Do not commit the `package-lock.json` generated during setup.
