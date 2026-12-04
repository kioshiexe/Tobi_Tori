<?php
/**
 * Stockwise Kitchen Inventory (for Tobi Tori Japanese Cuisine) — settings
 *
 * XAMPP defaults are filled in (user "root", empty password).
 * Change the database block to match your MySQL / MariaDB server.
 */
return [
    'db' => [
        'host' => '127.0.0.1',
        'port' => 3306,
        'name' => 'tobi_tori_inventory',
        'user' => 'root',
        'pass' => '',
    ],

    // All dates and "today" checks use this time zone.
    'timezone' => 'Asia/Manila',

    // Let anyone open html/register.html and create a staff account.
    // The very first account is always created as an admin.
    'allow_signup' => true,

    // Password reset codes.
    // true  = the code is also shown on screen (handy while testing on XAMPP).
    // false = the code is only emailed (needs the "mail" settings below).
    'show_reset_code' => true,
    'reset_code_minutes' => 15,

    // Who the restaurant is: used to sign restock emails to suppliers.
    'restaurant' => [
        'name'    => 'Tobi Tori Japanese Cuisine',
        'branch'  => 'General Trias Branch',
        'address' => 'General Trias, Cavite',
        'phone'   => '',          // e.g. '0917 123 4567' (shown under the signature)
        // "Open in Gmail" opens the email ready to send in this Gmail account.
        // Sign in to it once in the browser you use for the dashboard. No password is stored here.
        'gmail'   => 'tobitori.gentrias@gmail.com',
    ],

    // Sending email (Notify supplier page and password reset codes).
    // Leave "host" empty to turn sending off; you can still open each email
    // in Gmail or your email app from the Notify supplier page.
    //
    // Gmail: turn on 2-Step Verification for the Google account, then create an
    // App Password (Google Account > Security > App passwords) and paste the
    // 16 letters below. Your normal Gmail password will NOT work.
    'mail' => [
        'host'       => '',               // Gmail: 'smtp.gmail.com'
        'port'       => 587,              // 587 with 'tls', or 465 with 'ssl'
        'secure'     => 'tls',            // 'tls', 'ssl' or 'none'
        'username'   => '',               // the full Gmail address
        'password'   => '',               // the 16-letter App Password (spaces are fine)
        'from_email' => '',               // usually the same Gmail address
        'from_name'  => 'Tobi Tori Japanese Cuisine - General Trias',
    ],

    // Days ahead that count as "expiring soon".
    'expiring_soon_days' => 7,

    // Usage forecast: how many past days of usage it learns from (the latest week
    // counts double), and how many days ahead it plans. It warns about stock that
    // will run low within the plan days and suggests orders that last that long.
    'forecast_history_days' => 28,
    'forecast_plan_days'    => 7,

    // Show real PHP error messages in API responses. Keep false on a live server.
    'debug' => false,
];
