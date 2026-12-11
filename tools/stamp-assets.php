<?php
/**
 * stamp-assets.php — gives each script and stylesheet the app's pages load a version in its address, from what the file
 * holds: static/app.js becomes static/app.js?v=3f9c0a12be. .htaccess lets a browser keep a file with a version for a
 * year without asking again, so opening the app costs one request for the page and none for the 50-odd unchanged
 * scripts; a file that changes gets a new version, and so a new address, at the next deploy.
 *
 * deploy.sh runs it after every pull, on index.html and panel.html, and puts the two pages back as git has them before
 * the next pull. Running it again is harmless: a version already there is replaced.
 *
 *   php tools/stamp-assets.php            stamp index.html and panel.html
 *   php tools/stamp-assets.php --clear    take the versions out again
 *   php tools/stamp-assets.php --check    say what would change, change nothing
 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

$root = dirname(__DIR__);
$args = array_slice($argv, 1);
$clear = in_array('--clear', $args, true);
$check = in_array('--check', $args, true);

/** The page's HTML with every local script and stylesheet address given (or, with $clear, cleared of) its version. */
function stamp_page(string $html, string $root, bool $clear, array &$missing): string {
    return preg_replace_callback('/\b(src|href)="(static\/[A-Za-z0-9._\/-]+\.(?:m?js|css))(?:\?v=[0-9a-f]*)?"/',
        function ($m) use ($root, $clear, &$missing) {
            if ($clear) return "{$m[1]}=\"{$m[2]}\"";
            $file = "$root/{$m[2]}";
            if (!is_file($file)) { $missing[] = $m[2]; return $m[0]; }
            return "{$m[1]}=\"{$m[2]}?v=" . substr(sha1_file($file), 0, 10) . '"';
        }, $html);
}

$changed = 0;
foreach (['index.html', 'panel.html'] as $page) {
    $path = "$root/$page";
    $html = (string)file_get_contents($path);
    $missing = [];
    $new = stamp_page($html, $root, $clear, $missing);
    foreach ($missing as $m) fwrite(STDERR, "$page: $m is not there, so it was left as it is\n");
    if ($new === $html) continue;
    $changed++;
    if ($check) { echo "$page would change\n"; continue; }
    if (file_put_contents($path, $new) === false) { fwrite(STDERR, "Can't write $page\n"); exit(1); }
    echo ($clear ? 'Cleared' : 'Stamped') . " $page\n";
}
if (!$changed) echo "Nothing to change\n";
