## Requirements

- PHP **8.0 or newer** with the `pdo_mysql` extension (XAMPP has it on by default)
- MySQL **8** or MariaDB **10.4+** (XAMPP's MariaDB is fine)
- A modern browser (Chrome, Edge, Firefox, Safari)

## Setup with XAMPP

1. Copy the `tobi-tori-inventory` folder into `C:\xampp\htdocs\`.
2. Open the XAMPP Control Panel and start **Apache** and **MySQL**.
3. Open http://localhost/phpmyadmin, go to the **Import** tab and import, in this order:
   1. `database/schema.sql` (creates the database, tables and views)
   2. `database/seed.sql` (the admin account and ingredient categories; **no sample ingredients**, the kitchen starts empty)
   3. *Optional:* `database/demo-forecast.sql` (example kitchen with four weeks of history, to try the usage forecast)
4. Open http://localhost/tobi-tori-inventory/

## Using it on phones and other computers

The PC running XAMPP is the server. Other devices on the **same Wi-Fi** open it by that PC's address:

1. On the server PC, find its IPv4 address: open Command Prompt and run `ipconfig` (e.g. `192.168.1.25`).
2. On a phone or another computer on the same Wi-Fi, open
   `http://192.168.1.25/tobi-tori-inventory/html/login.html` (use your PC's address and folder name).

## Starting fresh

`seed.sql` has no sample ingredients. Importing it again **clears everything** (ingredients, stacks,
opened items, history and accounts) and leaves only the admin account and categories below.

## Login account (from `seed.sql`)

| Username | Password | Role |
|---|---|---|
| `admin` | `Admin@1234` | Admin |

## Folder structure

tobi-tori-inventory/
├── .htaccess                
├── index.html              
├── html/
│   ├── login.html          
│   ├── register.html          
│   ├── forgot-password.html  
│   └── dashboard.html        
├── css/
│   ├── base.css           
│   ├── auth.css          
│   └── app.css              
├── js/
│   ├── api.js              
│   ├── ui.js     
│   ├── store.js         
│   ├── auth.js              
│   ├── app.js                 
│   ├── forms.js               
│   ├── amount.js            
│   ├── select.js            
│   └── panels/                
├── api/
│   ├── config.php          
│   ├── bootstrap.php        
│   ├── auth.php             
│   ├── ingredients.php       
│   ├── stock.php            
│   ├── lots.php         
│   ├── inuse.php             
│   ├── records.php         
│   ├── expiry.php            
│   ├── suppliers.php       
│   ├── mailer.php           
│   ├── overview.php          
│   ├── reports.php           
│   ├── users.php           
│   ├── categories.php     
│   └── .htaccess            
├── database/
│   ├── schema.sql             Tables, keys and views
│   ├── seed.sql               Starter data: the admin account and categories only (no ingredients)
│   ├── demo-forecast.sql      Optional demo: 12 ingredients with four weeks of usage for the forecast
│   └── queries.sql           
├── docs/
│   ├── ERD.md               
│   ├── API.md               
│   └── screenshots/          
└── assets/img/                

