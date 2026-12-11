<?php
/**
 * config.example.php — copy to config.php and fill in.
 *
 *   cp api/config.example.php api/config.php
 *
 * config.php holds secrets (DB password, OAuth client secrets) and is
 * gitignored. On Apache the bundled .htaccess denies direct access to it, but
 * the most robust option is to keep it ABOVE the web root. lib.php looks for the
 * config in this order (first match wins), so no path editing is needed:
 *   1. the $CHRONICLE_CONFIG env var (absolute path)
 *   2. <one level above DOCUMENT_ROOT>/chronicle-config.php   (e.g. ~/chronicle-config.php)
 *   3. $HOME/chronicle-config.php
 *   4. api/config.php  (this in-tree location)
 * So to harden: `mv api/config.php ~/chronicle-config.php` and it just works.
 * Never commit the real config.
 *
 * This file returns a plain array; lib.php reads it via require.
 */

return [

  // --- Database (MySQL) -----------------------------------------------------
  'db' => [
    'host'     => '127.0.0.1',
    'port'     => 3306,
    // A database of GM's Almanac's own: it shares nothing with any other app.
    'name'     => 'chronicle',
    'user'     => 'chronicle_app',
    'password' => 'CHANGE_ME',
    'charset'  => 'utf8mb4',
  ],

  // --- Where the app lives --------------------------------------------------
  // Absolute base URL of the site (no trailing slash), used to build the OAuth
  // redirect_uri and to validate post-login redirects as same-origin.
  // At the root of its own domain this is e.g. 'https://gms-almanac.com'; in a
  // folder, 'https://example.com/almanac'.
  'base_url' => 'https://gms-almanac.com',

  // --- OAuth providers ------------------------------------------------------
  // GM's Almanac's own OAuth apps (a Google OAuth client and a GitHub OAuth
  // app, each named GM's Almanac so the consent screen says so). The callback is:
  //   <base_url>/api/auth/callback.php
  // Leave a provider's client_id empty to hide its sign-in button.
  'oauth' => [
    'google' => [
      'client_id'     => '',
      'client_secret' => '',
    ],
    'github' => [
      'client_id'     => '',
      'client_secret' => '',
    ],
  ],

  // --- First admin(s) -------------------------------------------------------
  // Identities here are auto-approved AND flagged admin on first sign-in, so the
  // owner can get in and approve everyone else. Match either the verified email
  // or the "provider:provider_user_id" form (e.g. "github:1432").
  // An account is a site admin only while it is listed here: take a line out and that account
  // is an ordinary one from its next request (and can then be revoked on Site Admin). Keep your
  // own line in, spelled as the email you sign in with, or you lose Site Admin until you put it back.
  'admin_identities' => [
    // 'you@gmail.com',
    // 'github:0000000',
  ],

  // --- Signup notification --------------------------------------------------
  // Discord or Slack "incoming webhook" URL. When a NEW user lands in the
  // pending queue, the server POSTs a short alert here (fire-and-forget).
  // Leave empty to disable notifications.
  'approval_webhook_url' => '',

  // --- Account status email -------------------------------------------------
  // When an admin approves (or revokes) a user, email them about it. Uses PHP
  // mail() (fire-and-forget; a failure never blocks the admin action). For
  // deliverability the 'from' MUST be an address on a domain your host is
  // authorized to send for (e.g. your site's domain), so SPF/DKIM align — a
  // gmail.com From from a shared host will be spam-filtered. One switch covers
  // these emails and the campaign invitations below: set enabled=false (or
  // leave 'from' empty) to disable. The approval message's sign-in link and the
  // invite links use 'base_url' above.
  // A GM inviting someone by an email with no approved account emails them the
  // invitation's link (Members tab); with this off, the GM copies the link instead.
  'approval_email' => [
    'enabled'        => false,
    'from'           => 'GM\'s Almanac <noreply@gms-almanac.com>',
    'subject'        => 'Your GM\'s Almanac account is approved',
    'revoke_subject' => 'Your GM\'s Almanac access was removed',
    'invite_subject' => "You're invited to a campaign on GM's Almanac",
    // 'reply_to' => 'you@example.com',   // optional
  ],

  // --- Session / cookie -----------------------------------------------------
  'session' => [
    // The session cookie's name. Keep it unique if another app ever shares the domain. With cookie_secure on, the
    // browser gets it as __Host-<name> (only this host, only over https, so no other subdomain can set it); a
    // browser still holding <name> is moved over without signing out.
    'name'            => 'chronicle_sid',
    'idle_timeout'    => 60 * 60 * 24 * 14,   // seconds of inactivity before logout (14d)
    'absolute_timeout'=> 60 * 60 * 24 * 60,   // hard cap on a session's life (60d)
    // How long the browser keeps the session cookie. Omit to follow
    // idle_timeout (the window slides on each request, capped by
    // absolute_timeout). Set 0 for a browser-session cookie that dies when the
    // browser closes -- more private on shared machines, but it means users
    // re-login every time they restart the browser.
    // 'cookie_lifetime' => 0,
    // Set false ONLY for local http testing; MUST be true in production (HTTPS).
    'cookie_secure'   => true,
    // Where session FILES live. Leave blank and the app puts them in
    // <parent of web root>/.chronicle-sessions/<session name> -- on shared hosting
    // that's your account home, outside the web root and owned by you. Keeping
    // them off the shared default (/tmp) is what stops another tenant's cleanup,
    // or a cron sweep that ignores gc_maxlifetime, from logging everyone out.
    // Set an absolute path here to override; it must be writable by PHP. If the
    // directory can't be used the app falls back to PHP's default rather than
    // breaking every login, and logs why when the path was set explicitly.
    'save_path'       => '',
  ],

  // --- Pictures and files ---------------------------------------------------
  // Pictures and files attached to Encyclopedia entries. They are kept OUTSIDE
  // the web root and only sent through the app, to people allowed to see them.
  // Leave 'path' blank and the app uses <parent of web root>/.chronicle-uploads
  // (on shared hosting, your account home), creating it if it can. Set an
  // absolute path to put them elsewhere; it must be writable by PHP and must not
  // be inside the web root (the app refuses one that is).
  // max_mb is the largest single file. PHP's own upload_max_filesize and
  // post_max_size (php.ini, or .user.ini on DreamHost-style hosts) must be at
  // least this big, or they win: e.g. upload_max_filesize = 10M, post_max_size = 12M.
  // campaign_mb caps the total of each campaign's files, and user_mb the total of each person's files across all their
  // campaigns (anyone can start a campaign, so without it a new campaign would always bring more room).
  'uploads' => [
    'path'        => '',
    'max_mb'      => 10,
    'campaign_mb' => 500,
    'user_mb'     => 1000,
  ],

  // Where tools/migrate.php (run by deploy.sh) saves a copy of the database before an upgrade. Empty means
  // ~/chronicle-backups. Must be outside the web root; the last 5 copies are kept.
  'backups' => ['path' => ''],

  // --- Find Image ------------------------------------------------------------
  // Find Image (on Encyclopedia entries, character portraits, maps and tokens) searches Openverse,
  // Wikimedia Commons, The Met, the Art Institute of Chicago and the Cleveland Museum of Art (no
  // keys needed), and Pixabay, Pexels, the Smithsonian, Europeana and DeviantArt (free keys needed;
  // each is left out until its key is here). The server does the searching, so these keys never
  // reach the browser.
  // contact: an email or web address sent with each request, as the Art Institute
  //   and Openverse ask, so they can reach you about your app's traffic.
  // openverse: optional. Without keys the anonymous rate limit applies; register at
  //   https://api.openverse.org/v1/#tag/auth/operation/register for higher limits.
  // smithsonian: optional. A free api.data.gov key (https://api.data.gov/signup/)
  //   adds the Smithsonian's CC0 pictures to the Museums tab.
  // europeana: optional. A free key (https://pro.europeana.eu/pages/get-api) adds Europeana's openly
  //   licensed pictures (thousands of European museums, the Rijksmuseum and SMK among them) to Museums.
  // pixabay: optional. A free key (sign in, then https://pixabay.com/api/docs/) turns on Pixabay, the
  //   best source of fantasy and science fiction illustrations. Its searches are kept for a day in
  //   the uploads folder, as Pixabay asks.
  // pexels: optional. A free key (https://www.pexels.com/api/) turns on Pexels' photos.
  // deviantart: register an app at https://www.deviantart.com/developers/ (any
  //   redirect URI will do; the app only uses "client credentials"). Leave the keys
  //   empty and the DeviantArt tab says it isn't set up.
  'image_search' => [
    'contact'    => '',
    'openverse'  => ['client_id' => '', 'client_secret' => ''],
    'smithsonian' => ['api_key' => ''],
    'europeana'  => ['api_key' => ''],
    'pixabay'    => ['api_key' => ''],
    'pexels'     => ['api_key' => ''],
    'deviantart' => ['client_id' => '', 'client_secret' => ''],
  ],

  // --- Fan wikis ------------------------------------------------------------
  // An Encyclopedia entry can add a summary from the campaign's fan wiki (picked in the campaign's Settings:
  // Wookieepedia, Memory Alpha, Tolkien Gateway…) and Find Image gets a tab for that wiki's pictures. The wikis are
  // listed in api/fanwikis-open.php and api/fanwikis-nonopen.php. No keys are needed; the 'contact' above is sent too.
  // enabled:   false turns fan wikis off everywhere (the buttons, the tab and the About page's list go).
  // open_only: true keeps only openly licensed text and pictures (CC BY-SA, CC BY, CC0, GNU FDL): no non-commercial
  //   wikis, no wikis without a licence and no "personal fair use" pictures. Set this before making the app
  //   commercial. tools/fanwiki-kill-switch.sh --non-open removes those from the code instead.
  'fan_wikis' => [
    'enabled'   => true,
    'open_only' => false,
  ],

  // --- Reports ---------------------------------------------------------------
  // Site Admin's Reports tab can send a report to GitHub as an issue. repo is where issues go (owner/name).
  // With no token, Send to GitHub opens GitHub's new issue page with the title and text filled in, for you to check
  // and submit there. With a token (a fine-grained personal access token with Issues: Read and write on that
  // repository only), the server opens the issue itself and keeps its link. The issue leaves out who sent the report
  // and its screenshot, since a public repository's issues are public.
  'github_reports' => [
    'repo'   => 'cheeplives/campaigntracker',
    'token'  => '',
    'labels' => ['bug'],
  ],

  // --- Limits ---------------------------------------------------------------
  // Per-IP throttling on sign-in and per-admin throttling on user changes (needs
  // the rate_limits table from db/schema.sql). Leave true; set false only to debug.
  'rate_limit_enabled' => true,
  // Changes (saves, uploads, deletions) one account may make a minute, far above what anyone clicking does, so a stuck
  // page or a script can't flood the database. Picture fetches from outside sites have their own, lower limits.
  'limits' => [
    'writes_per_minute' => 600,
    // So one account can't grow the database without bound (0 turns a limit off). Site admins have no campaign limit.
    'campaigns_per_account' => 50,     // campaigns a person may create (or copy) of their own
    'write_mb_per_day'      => 50,     // what one account may save in a day, uploads aside (they have uploads.user_mb)
    'invites_per_day'       => 50,     // campaign invitations (and so invite emails) one GM may send in a day
    'key_fresh_minutes'     => 10,     // making a panel link or an API key asks for a sign-in within this many minutes (0: never asks)
    'days_per_campaign'     => 40000,  // days with weather or notes, about a century
    'shifts_per_campaign'   => 200000, // shifts with an activity
    'events_per_campaign'   => 20000,
  ],
  // Only behind a CDN or reverse proxy (Cloudflare, a load balancer): the addresses or CIDR ranges it connects from.
  // Requests from those addresses are limited by the X-Forwarded-For address they pass on; everyone else by their own
  // address, as the header is easy to fake. Leave empty when PHP is reached directly (DreamHost without Cloudflare).
  // See docs/DEPLOY.md, "Behind a CDN or proxy".
  'trusted_proxies' => [],

  // The welcome tutorial (static/tour.js): tips that point out each page's parts the first time someone opens it. On
  // by default; false keeps it off for everyone who hasn't turned it on from their Account page.
  'tutorial' => true,

  // Set true only while debugging locally — leaks errors to the client. Keep
  // false in production (errors go to the PHP error log instead).
  'debug' => false,

  // Lets install.php create tables and run migrations from the browser. Not needed
  // when you can run commands on the server: deploy.sh upgrades the database with
  // tools/migrate.php. If you do turn it on, set it back to false afterwards. Once a site admin has signed
  // in, install.php also needs you signed in as a site admin.
  'allow_install' => false,
];
