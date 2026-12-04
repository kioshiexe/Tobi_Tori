# API reference

All endpoints live in `api/` and return JSON shaped like `{ "ok": true, ... }`, or
`{ "ok": false, "error": "message", "fields": { "field_name": "problem" } }` on failure.

- Sign-in uses a PHP session cookie.
- Every request that changes data (POST, PUT, DELETE) must send the header
  `X-CSRF-Token` with the token from `auth.php?action=session`. `js/api.js` does this for you.
- Status codes: `401` not logged in, `403` not allowed (role), `404` not found,
  `409` not possible in the current state, `419` token expired, `422` validation errors, `429` too many login attempts.
- Storage places are always one of: `Freezer`, `Chiller`, `Pantry`, `Dry Storage`.

## Accounts — `auth.php`

| Method | URL | Body | Notes |
|---|---|---|---|
| GET | `auth.php?action=session` | | Current user (or null), CSRF token, today's date |
| POST | `auth.php?action=login` | `login`, `password` | `login` is a username or email. 5 wrong tries locks for 5 minutes. Starts a session for this device only; other devices stay signed in |
| GET | `auth.php?action=ping` | | Keeps this device Active in Team; 401 when it was signed out |
| POST | `auth.php?action=logout` | | Signs out this device only |
| POST | `auth.php?action=register` | `full_name`, `email`, `password`, `confirm_password` | First account becomes admin, others staff. The username is made from the email (e.g. `ken.mori`, or `ken.mori2` if taken) |
| POST | `auth.php?action=forgot` | `email` | Sends a reset request for an admin to approve (same answer for unknown emails; 5 per hour per browser). If there is no other admin, the code is emailed at once (`dev_code` in test mode) |
| POST | `auth.php?action=reset` | `email`, `code`, `password`, `confirm_password` | Works only after approval. Signs the person out on every device |
| POST | `auth.php?action=change-password` | `current_password`, `password`, `confirm_password` | Logged-in user. Other devices are signed out |

## Ingredients — `ingredients.php`

| Method | URL | Body |
|---|---|---|
| GET | `ingredients.php` | Every ingredient with totals, `lots` (stacks), `in_use` (opened items) and `forecast` (see below). Also `plan_days` and `forecast_days` |
| POST | `ingredients.php` | New: `name`, `category_id`, `unit`, `reorder_point` and `target_stock` (optional, empty = 0), `default_storage`, `notes`, `quantity`, `expiry_date`.<br>**If the name already exists** (any capitalisation): only `quantity`, `storage_location`, `expiry_date`, `notes` are used, and the stock is added as a stack. Response has `stacked: true` |
| PUT | `ingredients.php?id=5` | `name`, `category_id`, `unit`, `reorder_point`, `target_stock`, `default_storage`, `notes` |
| DELETE | `ingredients.php?id=5` | Admins only |

## Log stock — `stock.php`

| Method | URL | Body |
|---|---|---|
| POST | `stock.php` | `ingredient_id`, `type`, `quantity`, `note` plus the fields below |
| GET | `stock.php?ingredient_id=5` | Last 10 history records for one ingredient |

| `type` | Extra fields | What happens |
|---|---|---|
| `usage` | `source` = `auto`, `lot:ID` or `use:ID` | Takes the amount out. `auto` uses opened items first, then the stack that expires first |
| `waste` | `source` (same as usage) | Same, logged as waste |
| `restock` | `storage_location`, `expiry_date` (optional) | Adds a stack, or joins the stack with the same expiry date and storage place |
| `opened` | `source` = `auto` or `lot:ID`, `storage_location`, `good_until` (optional) | Moves the amount from a stack into In-use stock. Total stock stays the same |

## Stacks — `lots.php`

| Method | URL | Body |
|---|---|---|
| PUT | `lots.php?id=9` | `quantity`, `storage_location`, `expiry_date`, `notes`. A different quantity is logged as a count correction |
| POST | `lots.php?id=9&action=discard` | Throws the whole stack out, logged as waste |

## In-use stock — `inuse.php`

| Method | URL | Body |
|---|---|---|
| GET | `inuse.php` | Opened items (`items`) and the 15 most recently finished (`recent`) |
| PUT | `inuse.php?id=4` | `quantity_left`, `storage_location`, `good_until`, `notes`. Less left than before = the difference is logged as used |
| POST | `inuse.php?id=4&action=used-up` | What's left is logged as used; the item closes |
| POST | `inuse.php?id=4&action=discard` | What's left is logged as waste |
| POST | `inuse.php?id=4&action=return` | What's left goes back onto its stack |

## History — `records.php` (admins only)

| Method | URL | Body |
|---|---|---|
| PUT | `records.php?id=12` | `amount` (stock records only: positive for restock/usage/waste, signed for count corrections), `note`, `created_at` |
| DELETE | `records.php?id=12` | Deletes the record. A stock record is undone first, so the stack or opened item it changed is corrected |

"Opened" and "Returned to storage" records only allow note and date changes; undo them with Return to storage.

## Dashboard data

| Method | URL | Returns |
|---|---|---|
| GET | `overview.php` | Headline counts, storage summary, restock list, items due soon, stock health, latest activity and `forecast`: `history_days`, `plan_days`, how many ingredients are forecast / `learning` / `idle`, `soon_count` and `soon` (up to 6 in-range ingredients that will reach their reorder point within the plan days, soonest first). Admins also get `reset_requests` (waiting password resets) |
| GET | `expiry.php` | Stacks with an expiry date and opened items with a good-until date, soonest first |
| GET | `reports.php?view=summary&days=30` | KPIs, inventory by category, daily activity, most active ingredients |
| GET | `reports.php?view=history&type=&q=&user_id=&date=&page=1&per_page=25` | History, 25 per page unless `per_page` is given (5–200; the page asks for 10, 25, 50 or 100). `type`: `stock` (all stock changes), `usage`, `restock`, `in_use`, `ingredients`, `accounts`. `user_id`: who recorded it. `date`: one day (YYYY-MM-DD). `from` / `to` also work for a date range; the chart's day view uses `type=stock&from=DAY&to=DAY` |
| GET | `reports.php?view=people` | Everyone with an account (`id`, `full_name`), for the "Recorded by" filter |
| GET | `reports.php?view=export-history&...` | Same filters as a CSV download |
| GET | `reports.php?view=export-inventory` | Every stack and opened item as CSV |

## Admin — `users.php`, `categories.php`

| Method | URL | Body |
|---|---|---|
| GET | `users.php` | Accounts with `online` and `devices` (Active now), plus `requests` (password resets): open ones, and finished ones (`status: used`, with `used_at`) until an admin removes them |
| POST | `users.php?action=approve-reset&id=7` | Makes a one-time code. Returns `code` for the admin to pass on, or `emailed: true` when it was emailed. Can't approve your own request |
| POST | `users.php?action=decline-reset&id=7` | Declines a request, or cancels an approved code |
| POST | `users.php?action=remove-reset&id=7` | Clears a finished request (the person already set a new password) from the list. Open requests can't be removed |
| POST | `users.php` | `full_name`, `username`, `email`, `password`, `role` |
| PUT | `users.php?id=3` | `full_name`, `email`, `role`, `is_active`, `password` (optional) |
| DELETE | `users.php?id=3` | Can't remove yourself or the last admin |
| GET | `categories.php` | Any signed-in user. Each category has `color` (`#rrggbb`) |
| POST / PUT | `categories.php` / `categories.php?id=2` | `name`, `color` (optional, `#rrggbb`). A new category without a color gets the first one from the list that no category uses yet. An older database gets the `color` column by itself on the first request |
| DELETE | `categories.php?id=2` | Only when no ingredient uses it |


## Suppliers and restock emails (`suppliers.php`)

| Method | URL | Body | Notes |
|---|---|---|---|
| GET | `suppliers.php` | | Suppliers, the last 30 requests, `mail.ready` (is sending set up) and the restaurant details |
| POST | `suppliers.php` | `name`, `email`, `contact_person`?, `phone`?, `notes`? | Add a supplier |
| PUT | `suppliers.php?id=3` | same | Edit a supplier |
| DELETE | `suppliers.php?id=3` | | Admins only. Past requests keep the supplier's name and email |
| DELETE | `suppliers.php?request=12` | | Admins only. Removes one restock request from the history |
| POST | `suppliers.php?action=send` | `to_email`, `supplier_id`?, `subject`, `body`, `items` [{`ingredient_id`, `quantity`}], `copy_me`? | Sends the email to `to_email` (any address) through the `mail` settings and records it. `supplier_id` is optional |
| POST | `suppliers.php?action=log` | same + `method` (`gmail`; `email_app` is kept for older records) | Records an email that was opened in Gmail |

## Usage forecast (the `forecast` object)

Every ingredient from `ingredients.php` (and each item in `overview.php`'s `restock` and `forecast.soon`) carries a forecast,
worked out in `forecast()` in `api/bootstrap.php`:

| Field | Meaning |
|---|---|
| `state` | `ok` (forecast ready), `learning` (less than 3 days of history or fewer than 2 days with usage) or `idle` (no usage in the history window) |
| `daily` | Average use per day. Only `usage` records count, from whole days before today, up to `forecast_history_days` (28). Days in the latest week count twice: `(used + used in the last 7 days) / (days + 7)` |
| `days_left`, `runs_out` | On hand ÷ `daily`, and the date that gives (today + whole days) |
| `low_in`, `low_on` | Days until stock reaches the reorder point (0 when it already has), and that date |
| `low_soon` | `true` when stock is above the reorder point today but `low_in` is less than `forecast_plan_days` (7) |
| `order` | Suggested order: `daily × plan days + what is missing below the reorder point`, capped so stock does not pass the target |
| `history_days`, `active_days` | Days of history used, and how many of them had usage |

