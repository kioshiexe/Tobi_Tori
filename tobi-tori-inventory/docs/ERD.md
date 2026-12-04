# Database design (ERD)

Database: `tobi_tori_inventory` (MySQL 8 / MariaDB 10.4+). The full SQL is in `database/schema.sql`.

GitHub, VS Code (with a Mermaid extension) and https://mermaid.live can draw the diagram below.

```mermaid
erDiagram
    users ||--o{ password_resets : "requests / approves"
    users ||--o{ user_sessions : "signed in on"
    users ||--o{ ingredients : "created"
    users ||--o{ stock_lots : "received"
    users ||--o{ in_use_items : "opened / finished"
    users ||--o{ inventory_records : "recorded / edited"
    users ||--o{ suppliers : "added"
    users ||--o{ supplier_requests : "sent"
    suppliers ||--o{ supplier_requests : "receives"
    categories ||--o{ ingredients : "groups"
    ingredients ||--o{ stock_lots : "has stacks"
    ingredients ||--o{ in_use_items : "has opened items"
    ingredients ||--o{ inventory_records : "appears in"
    stock_lots ||--o{ in_use_items : "opened from"
    stock_lots ||--o{ inventory_records : "changed by"
    in_use_items ||--o{ inventory_records : "changed by"

    users {
        INT id PK
        VARCHAR full_name
        VARCHAR username UK
        VARCHAR email UK
        VARCHAR password_hash
        ENUM role "admin | staff"
        TINYINT is_active
        DATETIME last_login_at
        DATETIME last_seen_at
    }
    user_sessions {
        INT id PK
        INT user_id FK
        CHAR token_hash UK "SHA-256 of the device's session token"
        VARCHAR device "e.g. Chrome on Android"
        VARCHAR ip_address
        DATETIME last_seen_at "Active when within 3 minutes"
    }
    password_resets {
        INT id PK
        INT user_id FK
        ENUM status "pending | approved | declined | used | replaced"
        VARCHAR code_hash "bcrypt of the 6-digit code, set on approval"
        TINYINT attempts
        DATETIME expires_at
        VARCHAR device
        INT handled_by FK "admin who approved or declined"
        DATETIME used_at
    }
    categories {
        INT id PK
        VARCHAR name UK
        SMALLINT sort_order
    }
    ingredients {
        INT id PK
        INT category_id FK
        VARCHAR name UK
        VARCHAR unit
        DECIMAL reorder_point
        DECIMAL target_stock
        ENUM default_storage "Freezer | Chiller | Pantry | Dry Storage"
        VARCHAR notes
    }
    stock_lots {
        INT id PK
        INT ingredient_id FK
        DECIMAL quantity "sealed amount left"
        ENUM storage_location "Freezer | Chiller | Pantry | Dry Storage"
        DATE expiry_date "NULL = no expiry"
        DATETIME received_at
        ENUM status "active | empty | discarded"
    }
    in_use_items {
        INT id PK
        INT ingredient_id FK
        INT lot_id FK "stack it came from"
        DECIMAL quantity_opened
        DECIMAL quantity_left
        ENUM storage_location
        DATE good_until
        ENUM status "in_use | used_up | discarded | returned"
        DATETIME opened_at
        DATETIME closed_at
    }
    inventory_records {
        BIGINT id PK
        VARCHAR record_type
        INT user_id FK
        INT ingredient_id FK
        VARCHAR ingredient_name "copy kept for history"
        INT lot_id FK
        INT in_use_id FK
        DECIMAL quantity_change "signed"
        VARCHAR unit
        VARCHAR note
        DATETIME created_at
        INT edited_by FK
        DATETIME edited_at
    }
    suppliers {
        INT id PK
        VARCHAR name UK
        VARCHAR contact_person
        VARCHAR email
        VARCHAR phone
        VARCHAR notes
        INT created_by FK
    }
    supplier_requests {
        INT id PK
        INT supplier_id FK
        VARCHAR supplier_name
        VARCHAR supplier_email
        VARCHAR subject
        TEXT body
        TEXT items "JSON list of items and amounts"
        ENUM method "sent, gmail, email_app"
        INT sent_by FK
        DATETIME created_at
    }
```

## Tables in plain words

| Table | What it holds |
|---|---|
| `users` | Everyone who can log in. Passwords are stored only as bcrypt hashes. |
| `suppliers` | Who to ask for more stock (Notify supplier page). |
| `supplier_requests` | Every restock email: sent from the system, or opened in Gmail / the email app. Keeps the supplier's name and email even if the supplier is removed. |
| `user_sessions` | One row per signed-in device, so many people (and one person on several devices) can be signed in at once. `last_seen_at` is updated every 30 seconds while the system is open; Team shows someone as Active when a device checked in within 3 minutes. Logging out deletes that device's row. |
| `password_resets` | "Forgot password" requests. Each starts `pending` until an admin approves it in Team, which stores the hash of a one-time 6-digit code (15 minutes, 5 tries, single use). A newer request replaces an older one. |
| `categories` | Ingredient groups (Seafood, Vegetables…). |
| `ingredients` | The catalog: one row per ingredient name, with its unit, reorder point, target stock and usual storage place. No quantity is stored here. |
| `stock_lots` | **Stacks** of sealed stock. Adding the same ingredient again creates a new stack; the same expiry date in the same storage place joins the existing stack. |
| `in_use_items` | **Opened or partly used** stock that is still good to use, with where it is kept and a "good until" date. |
| `inventory_records` | The history behind Reports & records: every restock, use, waste, opening and change. |

## How the numbers stay correct

- **On-hand stock** for an ingredient = its active stacks + its opened items. It is always calculated (view `v_ingredient_stock`), never typed in.
- **Opening** moves an amount from a stack into `in_use_items`. The total stays the same.
- **Using** takes from opened items first, then from the stack that expires first. Each piece is its own record.
- Every record that changes stock remembers **which stack or opened item** it changed (`lot_id` / `in_use_id`) and by how much (`quantity_change`).
  That is why an admin can **edit or delete** a record: the difference is applied back to that same stack or item.

## Storage places

Storage is limited to four values by an `ENUM` on `ingredients`, `stock_lots` and `in_use_items`:
**Freezer, Chiller, Pantry, Dry Storage**. The database rejects anything else.

## Views

| View | Used for |
|---|---|
| `v_lot_totals` | Sealed amount, nearest expiry and stack count per ingredient |
| `v_in_use_totals` | Opened amount, nearest good-until date and item count per ingredient |
| `v_ingredient_stock` | Each ingredient with sealed, in-use and total stock, its status (`ok`, `low`, `out`, `over`) and next date due |
| `v_expiry_calendar` | Everything on the calendar: stacks by expiry date (`kind = lot`) and opened items by good-until date (`kind = in_use`), with `days_left` |

## Delete rules

- Removing an **ingredient** deletes its stacks and opened items. History rows stay, and `ingredient_name` keeps them readable.
- Removing a **user** keeps every row they recorded; the history shows "Removed user".
- A **category** can only be removed when no ingredient uses it.
