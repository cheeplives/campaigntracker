<?php
/**
 * Character sheets (see docs/superpowers/specs/2026-10-29-character-sheets-design.md).
 *
 * Sheet templates are site-wide: anyone can use or fork one, only its author or a site admin changes it. A character
 * is one filled-in copy of a template in a campaign, with its own Encyclopedia entry (which holds its name), marked PC
 * or NPC. Values save one field at a time (character_field); the sheet's settings save with a version check. Fields
 * and sections the owner hides, and an NPC sheet not shown to players, never leave the server for other members.
 */
declare(strict_types=1);

// ---------- Layouts: the same rules as static/sheetlayout.js, which only gives the editor its messages ----------

const SHEET_TYPES = ['text', 'longtext', 'number', 'counter', 'pips', 'checkbox', 'choice', 'list'];
const SHEET_LIMITS = ['pages' => 20, 'sections' => 50, 'fields' => 1000, 'label' => 100, 'option' => 60, 'options' => 50, 'columns' => 10,
    'pips' => 30, 'rows' => 200, 'text' => 500, 'longtext' => 20000];
const SHEET_KEY = '/^[a-z][a-z0-9_]{0,39}$/';
// A field's optional mapping to a VTT's character data, for importing and syncing later: VTT name => {system, path}.
const SHEET_VTT_NAME = '/^[a-z][a-z0-9_]{0,19}$/';
const SHEET_VTT_SYSTEM = '/^[A-Za-z0-9_.-]{1,60}$/';
const SHEET_VTT_PATH = '/^[A-Za-z0-9_.\[\]-]{1,200}$/';
const SHEET_VTT_MAX = 8;
// A stat block's game: the ids of the dice roller's "Start from a game" list (static/dice-systems.js PRESETS; the
// stat block tests check the two lists match).
const DICE_GAMES = ['dnd5e', 'pf1', 'pf2', 'sotdl', 'cpred', 'traveller', 'age', 'd6', 'fate', 'rolemaster', 'pbta', 'ironsworn', 'daggerheart',
    'coc7', 'brp', 'deltagreen', 'wfrp4', 'ua', 'gurps', 'questworlds', 'cairn', 'v20', 'cofd', 'exalted', 'sr5', 'yze', 't2k4', 'blades',
    'sorcerer', 'l5r', 'ore', 'genesys', 'savage', '13thage', 'tov', 'a5e', 'ose', 'shadowdark', 'knave', 'morkborg', 'cypher', 'drawsteel',
    'gumshoe', 'dragonbane', 'eclipsephase', 'mothership', 'oracle'];

/** A layout as sent, checked and with only the properties it may have; fails with the first problem. A stat block's
 * ($statblock) section may be its abilities row (abilities: true), with how a score's modifier is worked out
 * (modifier: 'dnd'). */
function sheet_layout_in($layout, bool $statblock = false): array {
    $L = SHEET_LIMITS;
    if (!is_array($layout) || !isset($layout['sections']) || !is_array($layout['sections']) || !array_is_list($layout['sections']))
        fail('A template needs a list of sections');
    if (count($layout['sections']) > $L['sections']) fail("A template can have {$L['sections']} sections at most");
    $keys = [];
    $key = function ($k, string $what) use (&$keys): string {
        if (!is_string($k) || !preg_match(SHEET_KEY, $k)) fail("$what has a key that isn't lower-case letters, digits and _ (starting with a letter, 40 at most)");
        if (isset($keys[$k])) fail("The key \"$k\" is used twice");
        $keys[$k] = true;
        return $k;
    };
    $label = function ($s, string $what) use ($L): string {
        if (!is_string($s) || trim($s) === '' || mb_strlen($s) > $L['label']) fail("$what are 1 to {$L['label']} characters");
        return $s;
    };
    $out = [];
    $n = 0;
    $pages = [];
    $holdings = false;
    foreach ($layout['sections'] as $s) {
        if (!is_array($s) || !isset($s['fields']) || !is_array($s['fields']) || !array_is_list($s['fields'])) fail('Each section needs a list of fields');
        $sec = ['key' => $key($s['key'] ?? null, 'A section'), 'title' => $label($s['title'] ?? null, 'Section titles')];
        if (isset($s['page'])) $pages[$sec['page'] = $label($s['page'], 'Page names')] = true;
        if (isset($s['width'])) {
            if (!in_array($s['width'], ['full', 'half', 'third', 'two-thirds'], true)) fail("Section \"{$sec['title']}\": a section's width is full, half, third or two-thirds");
            if ($s['width'] !== 'full') $sec['width'] = $s['width'];   // full is the usual, so it isn't kept
        }
        if (isset($s['compact'])) {
            if (!is_bool($s['compact'])) fail("Section \"{$sec['title']}\": compact is on or off");
            if ($s['compact']) $sec['compact'] = true;
        }
        // a stat block's row of ability scores, each in its own column, with the modifier a score gives beside it
        if (!empty($s['abilities']) || isset($s['modifier'])) {
            if (!$statblock) fail('Only a stat block has an abilities row');
            if (isset($s['abilities']) && !is_bool($s['abilities'])) fail("Section \"{$sec['title']}\": abilities is on or off");
            if (!empty($s['abilities'])) $sec['abilities'] = true;
            if (isset($s['modifier'])) {
                if ($s['modifier'] !== 'dnd' || empty($s['abilities'])) fail("Section \"{$sec['title']}\": a modifier is \"dnd\", on an abilities row");
                $sec['modifier'] = 'dnd';
            }
        }
        // the Holdings page: the character's own funds, gear and holdings, drawn like Party → Holdings, in place of fields
        if (isset($s['holdings'])) {
            if (!is_bool($s['holdings'])) fail("Section \"{$sec['title']}\": holdings is on or off");
            if ($s['holdings']) {
                if ($s['fields']) fail("Section \"{$sec['title']}\": a Holdings section has no fields of its own");
                if ($holdings) fail('A template can have one Holdings section');
                if ($statblock) fail('A stat block has no Holdings page');
                $sec['holdings'] = $holdings = true;
            }
        }
        $sec['fields'] = [];
        foreach ($s['fields'] as $f) {
            if (++$n > $L['fields']) fail("A template can have {$L['fields']} fields at most");
            if (!is_array($f)) fail('A field is not a field');
            $name = 'Field "' . (is_string($f['label'] ?? null) ? $f['label'] : '?') . '"';
            $field = ['key' => $key($f['key'] ?? null, $name), 'label' => $label($f['label'] ?? null, 'Field labels')];
            $type = $f['type'] ?? null;
            if (!in_array($type, SHEET_TYPES, true)) fail("$name has a type this app doesn't know: " . json_encode($type));
            $field['type'] = $type;
            foreach (['play', 'summary'] as $b) if (!empty($f[$b])) $field[$b] = true;
            foreach (['min', 'max'] as $b) if (isset($f[$b])) {
                if (!is_int($f[$b]) && !is_float($f[$b])) fail("$name: $b must be a number");
                $field[$b] = $f[$b];
            }
            if ($type === 'pips') {
                if (!is_int($f['count'] ?? null) || $f['count'] < 1 || $f['count'] > $L['pips']) fail("$name needs 1 to {$L['pips']} pips");
                $field['count'] = $f['count'];
            }
            if ($type === 'choice') {
                $o = $f['options'] ?? null;
                if (!is_array($o) || !array_is_list($o) || !$o || count($o) > $L['options']) fail("$name needs 1 to {$L['options']} options");
                foreach ($o as $x) if (!is_string($x) || trim($x) === '' || mb_strlen($x) > $L['option']) fail("$name: options are 1 to {$L['option']} characters");
                $field['options'] = $o;
            }
            if ($type === 'list') {
                $c = $f['columns'] ?? null;
                if (!is_array($c) || !array_is_list($c) || !$c || count($c) > $L['columns']) fail("$name needs 1 to {$L['columns']} columns");
                $ck = [];
                foreach ($c as $col) {
                    if (!is_array($col) || !is_string($col['key'] ?? null) || !preg_match(SHEET_KEY, $col['key']) || isset($ck[$col['key']]))
                        fail("$name has a column without a proper key");
                    $ck[$col['key']] = true;
                    $column = ['key' => $col['key'], 'label' => $label($col['label'] ?? null, 'Column labels')];
                    // a column's own width: narrow (a weight, a count), normal, or wide (long text); left out, the sheet works it out from the label
                    if (isset($col['width'])) {
                        if (!in_array($col['width'], ['narrow', 'normal', 'wide'], true)) fail("$name: a column's width is narrow, normal or wide");
                        $column['width'] = $col['width'];
                    }
                    $field['columns'][] = $column;
                }
            }
            if (isset($f['size'])) {
                if (!in_array($f['size'], ['small', 'medium', 'large', 'full'], true)) fail("$name: a box size is small, medium, large or full");
                if ($f['size'] !== 'medium') $field['size'] = $f['size'];   // medium is the usual size, so it isn't kept
            }
            if (isset($f['cols'])) {
                if (!is_int($f['cols']) || $f['cols'] < 1 || $f['cols'] > 12) fail("$name: a box is 1 to 12 half-columns wide");
                $field['cols'] = $f['cols'];
            }
            if (isset($f['vtt'])) {
                $v = $f['vtt'];
                if (!is_array($v) || array_is_list($v) || count($v) > SHEET_VTT_MAX) fail("$name: a VTT mapping names each VTT (" . SHEET_VTT_MAX . ' at most) with its system and path');
                foreach ($v as $vtt => $m) {
                    if (!preg_match(SHEET_VTT_NAME, (string)$vtt) || !is_array($m) || !is_string($m['system'] ?? null) || !is_string($m['path'] ?? null)
                        || !preg_match(SHEET_VTT_SYSTEM, $m['system']) || !preg_match(SHEET_VTT_PATH, $m['path']))
                        fail("$name: each VTT mapping needs a lower-case VTT name, a system and a data path (letters, digits, _ . - [ ])");
                    $field['vtt'][(string)$vtt] = ['system' => $m['system'], 'path' => $m['path']];
                }
            }
            $sec['fields'][] = $field;
        }
        $out[] = $sec;
    }
    if (count($pages) > $L['pages']) fail("A template can have {$L['pages']} pages at most");
    $layout = ['sections' => $out];
    if (strlen(json_encode($layout, JSON_UNESCAPED_UNICODE)) > 1_000_000) fail('That template is too large', 413);
    return $layout;
}

// ---------- Templates ----------

/** Templates with their author, use and fork counts and the template each was forked from, A to Z by name; $where is SQL on t. */
function templates_query(string $where, array $args): array {
    $st = db()->prepare("SELECT t.id, t.name, t.game, t.edition, t.kind, t.dice_game, t.author_id, t.forked_from_id, t.version, t.is_listed, t.starter_key, t.updated_at,
            " . user_name_sql() . " AS author, o.name AS forked_from_name,
            (SELECT COUNT(*) FROM sheet_characters c WHERE c.template_id=t.id) AS uses,
            (SELECT COUNT(*) FROM sheet_templates f WHERE f.forked_from_id=t.id) AS forks
        FROM sheet_templates t LEFT JOIN users u ON u.id=t.author_id LEFT JOIN sheet_templates o ON o.id=t.forked_from_id
        WHERE $where ORDER BY t.name, t.edition, t.id");
    $st->execute($args);
    return array_map('template_out', $st->fetchAll());
}
function template_out(array $t): array {
    $me = me();
    $mine = $t['author_id'] !== null && (int)$t['author_id'] === $me['id'];
    return ['id' => (int)$t['id'], 'name' => $t['name'], 'game' => $t['game'], 'edition' => $t['edition'],
        'kind' => $t['kind'], 'dice_game' => $t['dice_game'],
        'author' => $t['author_id'] === null ? ($t['starter_key'] !== null ? 'GM\'s Almanac' : 'Someone') : (string)$t['author'],
        'mine' => $mine, 'can_edit' => $mine || $me['is_admin'], 'is_listed' => (bool)$t['is_listed'], 'version' => (int)$t['version'],
        'uses' => (int)$t['uses'], 'forks' => (int)$t['forks'],
        'forked_from' => $t['forked_from_id'] !== null ? ['id' => (int)$t['forked_from_id'], 'name' => $t['forked_from_name']] : null,
        'starter' => $t['starter_key'] !== null, 'updated_at' => $t['updated_at']];
}
/** One template's row, with its layout decoded; 404 when there is none. */
function template_row(int $id): array {
    $st = db()->prepare('SELECT * FROM sheet_templates WHERE id=?');
    $st->execute([$id]);
    $t = $st->fetch() ?: fail('Template not found', 404);
    $t['layout'] = json_decode($t['layout'], true);
    return $t;
}
function template_full(int $id): array {
    return (templates_query('t.id=?', [$id])[0] ?? fail('Template not found', 404)) + ['layout' => template_row($id)['layout']];
}
/** Refuse an unlisted template (404, as if there were none) to anyone but its author, a site admin, or a member of a
 * campaign where a character uses it: unlisting keeps it private, not only out of the library's list. */
function need_template_visible(array $t): void {
    $me = me();
    if ((int)$t['is_listed'] || $me['is_admin'] || ($t['author_id'] !== null && (int)$t['author_id'] === $me['id'])) return;
    $st = db()->prepare('SELECT 1 FROM sheet_characters c JOIN campaign_members m ON m.campaign_id=c.campaign_id AND m.user_id=? WHERE c.template_id=? LIMIT 1');
    $st->execute([$me['id'], $t['id']]);
    if (!$st->fetchColumn()) fail('Template not found', 404);
}
function need_template_editor(array $t): void {
    $me = me();
    if (!$me['is_admin'] && ($t['author_id'] === null || (int)$t['author_id'] !== $me['id']))
        fail('Only its author can change this template. Fork it to make your own', 403);
}

/** The template actions; none belongs to a campaign. */
function templates_action(string $action): void {
    $me = me();
    switch ($action) {
        case 'templates':
            $q = trim((string)str_in($_GET['q'] ?? null, 100));
            $where = '(t.is_listed=1 OR t.author_id=?)';
            $args = [$me['id']];
            if ($q !== '') {
                $where .= ' AND (t.name LIKE ? OR t.game LIKE ? OR t.edition LIKE ?)';
                $like = '%' . addcslashes($q, '%_\\') . '%';
                array_push($args, $like, $like, $like);
            }
            out(['templates' => templates_query($where, $args), 'requests_on' => site_setting('game_requests_off') !== '1']);
        case 'template':
            $id = int_in($_GET['id'] ?? null, 1);
            need_template_visible(template_row($id));
            out(['template' => template_full($id), 'forks' => templates_query('t.forked_from_id=? AND (t.is_listed=1 OR t.author_id=?)', [$id, $me['id']])]);
        case 'template_save':
            $name = trim(preg_replace('/\s+/u', ' ', (string)str_in(p('name'), 150, false)));
            $game = trim(preg_replace('/\s+/u', ' ', (string)str_in(p('game'), 100, false)));
            if ($name === '') fail('Give the template a name');
            if ($game === '') fail('Say which game it is for');
            $edition = trim((string)str_in(p('edition'), 60));
            $id = p('id') ? int_in(p('id'), 1) : null;
            $t = $id ? template_row($id) : null;
            // a sheet or a stat block, said when it is made and kept from then on: its characters are drawn by it
            $kind = $t ? $t['kind'] : (p('kind') ?? 'sheet');
            if (!in_array($kind, ['sheet', 'statblock'], true)) fail('A template is a sheet or a stat block');
            if ($t && p('kind') !== null && p('kind') !== $kind) fail('A template stays a sheet or a stat block. Make a new one instead');
            $diceGame = p('dice_game') === null || p('dice_game') === '' ? null : p('dice_game');
            if ($diceGame !== null && $kind !== 'statblock') fail('Only a stat block is for a dice game');
            if ($diceGame !== null && !in_array($diceGame, DICE_GAMES, true)) fail('That is not one of the dice roller\'s games');
            $layout = json_encode(sheet_layout_in(p('layout'), $kind === 'statblock'), JSON_UNESCAPED_UNICODE);
            if ($id) {
                need_template_editor($t);
                $listed = p('is_listed') === null ? (int)$t['is_listed'] : (p('is_listed') ? 1 : 0);
                $st = db()->prepare('UPDATE sheet_templates SET name=?, game=?, edition=?, dice_game=?, layout=?, is_listed=?, version=version+1 WHERE id=? AND version=?');
                $st->execute([$name, $game, $edition, $diceGame, $layout, $listed, $id, int_in(p('version'), 1)]);
                if (!$st->rowCount()) fail('This template was saved by someone else after you opened it. Reload it and make your change again', 409, 'stale');
                // the sheets its author plays, or runs as a GM, follow it at once; anyone else's wait for their player or GM to take the change
                characters_take_template("c.template_id=? AND (c.owner_id=? OR EXISTS (SELECT 1 FROM campaign_members m WHERE m.campaign_id=c.campaign_id AND m.user_id=? AND m.role='gm'))", [$id, $me['id'], $me['id']]);
            } else {
                db()->prepare('INSERT INTO sheet_templates (name, game, edition, kind, dice_game, author_id, layout, is_listed) VALUES (?,?,?,?,?,?,?,?)')
                    ->execute([$name, $game, $edition, $kind, $diceGame, $me['id'], $layout, p('is_listed') === false ? 0 : 1]);
                $id = (int)db()->lastInsertId();
            }
            out(['ok' => true, 'template' => template_full($id)]);
        case 'template_fork':
            $t = template_row(int_in(p('id'), 1));
            need_template_visible($t);
            db()->prepare('INSERT INTO sheet_templates (name, game, edition, kind, dice_game, author_id, forked_from_id, layout) VALUES (?,?,?,?,?,?,?,?)')
                ->execute([$t['name'], $t['game'], $t['edition'], $t['kind'], $t['dice_game'], $me['id'], $t['id'], json_encode($t['layout'], JSON_UNESCAPED_UNICODE)]);
            out(['ok' => true, 'template' => template_full((int)db()->lastInsertId())]);
        case 'sheet_import_fetch':
            // a character from Pathbuilder 2e (its Export JSON link) or D&D Beyond (a public character's page), fetched
            // here as the browser can't reach either; only those two hosts, by the number in the link
            $url = trim((string)str_in(p('url'), 300));
            if (preg_match('~^(?:https?://)?(?:www\.)?pathbuilder2e\.com/json\.php\?id=(\d{1,12})$~i', $url, $m))
                $get = "https://pathbuilder2e.com/json.php?id=$m[1]";
            elseif (preg_match('~^(?:https?://)?(?:www\.)?dndbeyond\.com/(?:profile/[^/?#]+/)?characters/(\d{1,12})(?:[/?#].*)?$~i', $url, $m))
                $get = "https://character-service.dndbeyond.com/character/v5/character/$m[1]";
            else fail('Paste a Pathbuilder 2e Export JSON link or a D&D Beyond character link');
            // each call holds a PHP worker for up to 15 seconds on a third party's server: a modest cap per account
            rate_limit('sheet_import', (string)$me['id'], 10, 60);
            $r = http_request('GET', $get, ['timeout' => 15, 'compress' => true, 'max_bytes' => 5_000_000,
                'headers' => ['Accept: application/json', 'User-Agent: GMsAlmanac/1.0']]);
            $json = $r['status'] === 200 ? json_decode($r['body'], true) : null;
            if (!is_array($json) || (isset($json['success']) && !$json['success']))
                fail(str_contains($get, 'dndbeyond') ? "D&D Beyond didn't send that character. Its privacy must be Public (in the character's Home > Manage > Character Privacy)" : "Pathbuilder didn't send that character. Check the link from its Export JSON", 502);
            out(['json' => $json]);

        case 'template_delete':
            $t = template_row(int_in(p('id'), 1));
            need_template_editor($t);
            $st = db()->prepare('SELECT COUNT(*) FROM sheet_characters WHERE template_id=?');
            $st->execute([$t['id']]);
            if ((int)$st->fetchColumn()) fail('Characters use this template. Unlist it instead', 409, 'in_use');
            db()->prepare('DELETE FROM sheet_templates WHERE id=?')->execute([$t['id']]);
            out(['ok' => true]);
    }
}

// ---------- Values: the same rules as SheetLayout.coerce / reconcile / visibleTo ----------

/** [ok, value as stored] for a value of field $f. */
function sheet_value(array $f, $v): array {
    $num = function ($x): array {
        if ($x === null || $x === '') return [true, null];
        if (is_int($x) || is_float($x)) return [true, $x];
        return is_string($x) && is_numeric(trim($x)) ? [true, trim($x) + 0] : [false, null];
    };
    switch ($f['type']) {
        case 'text': case 'longtext':
            if ($v === null) return [true, ''];
            return is_string($v) && mb_strlen($v) <= SHEET_LIMITS[$f['type']] ? [true, $v] : [false, null];
        case 'number': return $num($v);
        case 'counter':
            if (!is_array($v) || array_is_list($v) && $v) return [false, null];
            [$ok1, $c] = $num($v['cur'] ?? null);
            [$ok2, $m] = $num($v['max'] ?? null);
            return $ok1 && $ok2 ? [true, ['cur' => $c, 'max' => $m]] : [false, null];
        case 'pips': return is_int($v) && $v >= 0 && $v <= $f['count'] ? [true, $v] : [false, null];
        case 'checkbox': return is_bool($v) ? [true, $v] : [false, null];
        // one of its options, or a custom entry typed in its place
        case 'choice': return $v === null || is_string($v) && mb_strlen($v) <= SHEET_LIMITS['text'] ? [true, $v] : [false, null];
        case 'list':
            if (!is_array($v) || !array_is_list($v) || count($v) > SHEET_LIMITS['rows']) return [false, null];
            $cols = array_column($f['columns'] ?? [], 'key');
            $rows = [];
            foreach ($v as $r) {
                if (!is_array($r) || (array_is_list($r) && $r)) return [false, null];
                $row = [];
                foreach ($cols as $k) {
                    if (!isset($r[$k])) continue;
                    if (!is_string($r[$k]) && !is_int($r[$k]) && !is_float($r[$k])) return [false, null];
                    $s = (string)$r[$k];
                    if (mb_strlen($s) > SHEET_LIMITS['text']) return [false, null];
                    $row[$k] = $s;
                }
                $rows[] = (object)$row;
            }
            return [true, $rows];
    }
    return [false, null];
}
/** key => [field, section key] for every field of a layout. */
function sheet_fields(array $layout): array {
    $out = [];
    foreach ($layout['sections'] as $s) foreach ($s['fields'] as $f) $out[$f['key']] = [$f, $s['key']];
    return $out;
}
/** [values that fit the layout, old: [{key, value}] that no longer do]. */
function sheet_reconcile(array $layout, array $values): array {
    $f = sheet_fields($layout);
    $ok = [];
    $old = [];
    foreach ($values as $k => $v) {
        [$fits, $val] = isset($f[$k]) ? sheet_value($f[$k][0], $v) : [false, null];
        if ($fits) $ok[$k] = $val;
        if (!$fits || sheet_stale_list($f[$k][0], $v)) $old[] = ['key' => (string)$k, 'value' => $v];
    }
    return [$ok, $old];
}
/** Whether a list's stored rows hold a column the field no longer has (a renamed or removed column), which reading
 * it with the current columns would drop. */
function sheet_stale_list(array $f, $v): bool {
    if ($f['type'] !== 'list' || !is_array($v)) return false;
    $cols = array_flip(array_column($f['columns'] ?? [], 'key'));
    foreach ($v as $r) if (is_array($r)) foreach ($r as $k => $_) if (!isset($cols[$k])) return true;
    return false;
}
/** The values someone may see: hidden fields, and the fields of hidden sections, left out unless $full. */
function sheet_visible(array $layout, array $values, array $hidden, bool $full): array {
    if ($full) return $values;
    $h = array_flip($hidden);
    $out = [];
    foreach ($layout['sections'] as $s) {
        if (isset($h[$s['key']])) continue;
        foreach ($s['fields'] as $f) if (!isset($h[$f['key']]) && array_key_exists($f['key'], $values)) $out[$f['key']] = $values[$f['key']];
    }
    return $out;
}

/** A character's own maximums on its dot/box tracks, as stored: field key => pips, kept only for a pips field of
 * the layout now and below its count (a template that changed leaves the rest out, so they read as the full count). */
function sheet_caps(array $layout, ?string $stored): array {
    $f = sheet_fields($layout);
    $out = [];
    foreach (json_decode((string)$stored, true) ?: [] as $k => $n)
        if (isset($f[$k]) && $f[$k][0]['type'] === 'pips' && is_int($n) && $n >= 0 && $n < $f[$k][0]['count']) $out[(string)$k] = $n;
    return $out;
}

// ---------- Characters ----------

/** A character of campaign $cid with its entry's name and secrecy and its template; 404 when this member can't see it. */
function character_row(int $cid, int $id, bool $isGm): array {
    $c = character_rows($cid, $isGm, $id)[0] ?? null;
    if (!$c) fail('Character not found', 404);
    return $c;
}
/** The characters of campaign $cid this member can see (players don't see those of GM-only entries), or just $id. */
function character_rows(int $cid, bool $isGm, ?int $id = null): array {
    $st = db()->prepare('SELECT c.*, e.name, e.is_secret AS entry_secret, t.name AS template_name, t.game, t.kind AS template_kind, COALESCE(c.layout, t.layout) AS layout, t.version AS tversion,
            ' . user_name_sql() . ' AS owner_name, m.user_id IS NOT NULL AS owner_in_campaign, m.role AS owner_role,
            pa.id AS portrait_file, pa.is_secret AS portrait_secret, pa.frame_x, pa.frame_y, pa.frame_zoom
        FROM sheet_characters c JOIN encyclopedia_entries e ON e.id=c.entry_id JOIN sheet_templates t ON t.id=c.template_id
        LEFT JOIN users u ON u.id=c.owner_id LEFT JOIN campaign_members m ON m.campaign_id=c.campaign_id AND m.user_id=c.owner_id
        LEFT JOIN attachments pa ON pa.id=c.portrait_id AND pa.campaign_id=c.campaign_id AND pa.parent_type=\'encyclopedia\' AND pa.parent_id=c.entry_id
            AND (pa.kind=\'image\' OR (pa.kind=\'embed\' AND pa.embed_src IS NOT NULL))
        WHERE c.campaign_id=?' . ($isGm ? '' : ' AND (e.is_secret=0 OR c.owner_id=?)') . ($id !== null ? ' AND c.id=?' : '') . ' ORDER BY c.id');
    $st->execute(array_merge([$cid], $isGm ? [] : [(int)me()['id']], $id !== null ? [$id] : []));
    return $st->fetchAll();
}
/** Whether this member sees the whole sheet (its owner or a GM) and may change it. */
function character_full(array $c, bool $isGm): bool {
    return $isGm || ($c['owner_id'] !== null && (int)$c['owner_id'] === me()['id']);
}
/** A character's portrait as this member may see it: the picture picked for it (portrait_id), while it is still one of
 * its entry's pictures and not GM only to a player, else its entry's first picture ($pics, from entry_pics()). */
function character_pic(array $c, bool $isGm, array $pics): ?string {
    if ($c['portrait_file'] !== null && ($isGm || !(int)$c['portrait_secret']))
        return pic_url((int)$c['campaign_id'], (int)$c['portrait_file'], $c);
    return $pics[(int)$c['entry_id']] ?? null;
}
/** The card: who and what it is, its portrait, its Play and Summary fields as this member may see them. */
function character_card(array $c, bool $isGm, array $pics = []): array {
    $full = character_full($c, $isGm);
    $visible = $full || $c['kind'] === 'pc' || (int)$c['sheet_public'];
    $layout = json_decode($c['layout'], true);
    [$values] = sheet_reconcile($layout, json_decode($c['field_values'], true) ?: []);
    $values = $visible ? sheet_visible($layout, $values, json_decode($c['hidden'], true) ?: [], $full) : [];
    $caps = sheet_caps($layout, $c['pip_caps'] ?? null);
    $play = [];
    $summary = [];
    $hasPlay = false;   // the template has Play fields, filled in or not: the card offers its Play view
    if ($visible) foreach (sheet_fields($layout) as $k => [$f]) {
        if (!empty($f['play'])) $hasPlay = true;
        if (!array_key_exists($k, $values)) continue;
        if (!empty($f['play'])) $play[] = ['key' => $k, 'label' => $f['label'], 'type' => $f['type'], 'value' => $values[$k]] + (isset($f['count']) ? ['count' => $f['count']] : []) + (isset($caps[$k]) ? ['cap' => $caps[$k]] : []);
        if (!empty($f['summary'])) $summary[] = ['key' => $k, 'label' => $f['label'], 'value' => $values[$k]];
    }
    return ['id' => (int)$c['id'], 'entry_id' => (int)$c['entry_id'], 'name' => $c['name'], 'kind' => $c['kind'],
        'owner' => $c['owner_id'] !== null ? ['id' => (int)$c['owner_id'], 'name' => (string)$c['owner_name']] : null,
        'owner_in_campaign' => (bool)$c['owner_in_campaign'], 'secret' => (bool)(int)$c['entry_secret'],
        'template' => ['id' => (int)$c['template_id'], 'name' => $c['template_name'], 'game' => $c['game']],
        'statblock' => $c['template_kind'] === 'statblock',
        'play' => $play, 'has_play' => $hasPlay, 'summary' => $summary, 'sheet_visible' => $visible, 'sheet_public' => (bool)(int)$c['sheet_public'],
        'can_edit' => $full, 'version' => (int)$c['version'], 'pic' => character_pic($c, $isGm, $pics), 'portrait_id' => $c['portrait_file'] !== null && ($isGm || !(int)$c['portrait_secret']) ? (int)$c['portrait_file'] : null,
        'party_group_id' => $c['party_group_id'] !== null ? (int)$c['party_group_id'] : null, 'owner_is_player' => $c['owner_role'] === 'player'];
}
/** Each entry's character for the Encyclopedia, as entry id => {id, kind, sheet_visible, owner, game, summary, pic}: the
 * Summary fields as this member may see them (none when the sheet is hidden from them). */
function characters_by_entry(int $cid, bool $isGm): array {
    $out = [];
    foreach (character_rows($cid, $isGm) as $c) {
        $card = character_card($c, $isGm);
        $out[$card['entry_id']] = ['id' => $card['id'], 'kind' => $card['kind'], 'sheet_visible' => $card['sheet_visible'],
            'owner' => $card['owner'], 'game' => $card['template']['game'], 'summary' => $card['summary'], 'statblock' => $card['statblock'],
            'pic' => $card['pic']];   // the portrait picked on the sheet (null: the entry's first picture stands in)
    }
    return $out;
}
/** Write a character's name into character_name for every member whose active character it is. */
function character_names_sync(int $entryId): void {
    db()->prepare('UPDATE campaign_members m JOIN sheet_characters c ON c.id=m.active_character_id JOIN encyclopedia_entries e ON e.id=c.entry_id
        SET m.character_name=e.name WHERE c.entry_id=? AND c.owner_id=m.user_id AND e.is_secret=0')->execute([$entryId]);
}
/** A name for a character's entry that no other entry of the campaign has (but $exceptEntry). */
function character_name_in(int $cid, $v, bool $isGm, ?int $exceptEntry = null): string {
    $name = entry_name($v);
    secret_name_guard($cid);
    $e = entry_by_name($cid, $name);
    if ($e && (int)$e['id'] !== $exceptEntry) {
        if (!$isGm && (int)$e['is_secret']) secret_name_taken($cid, 'name_taken');
        fail('An entry is already called that. Pick another name, or add a sheet to that entry', 409, 'name_taken');
    }
    return $name;
}
/** Member $uid's character name in campaign $cid, as the Members tab shows it (empty for none). */
function db_member_character_name(int $cid, int $uid): string {
    $st = db()->prepare('SELECT character_name FROM campaign_members WHERE campaign_id=? AND user_id=?');
    $st->execute([$cid, $uid]);
    return (string)$st->fetchColumn();
}
function member_role(int $cid, int $uid): ?string {
    $st = db()->prepare('SELECT role FROM campaign_members WHERE campaign_id=? AND user_id=?');
    $st->execute([$cid, $uid]);
    return $st->fetchColumn() ?: null;
}
const PRESENCE_SECONDS = 40;
/** The colours the PC and NPC tags are made with, the first time a campaign needs one. */
const CHARACTER_KIND_TAGS = ['pc' => ['PC', '#2563eb'], 'npc' => ['NPC', '#7c3aed']];
/** Tag entry $entryId PC or NPC as $kind says, taking off the other (the tags are made the first time they are needed;
 * a campaign's own tag of that name, in any case, is the one used). */
function character_kind_tag(int $cid, int $entryId, string $kind): void {
    $pdo = db();
    $ids = [];
    foreach (CHARACTER_KIND_TAGS as $k => [$name, $color]) {
        $st = $pdo->prepare('SELECT id FROM encyclopedia_tag_names WHERE campaign_id=? AND name=?');
        $st->execute([$cid, $name]);
        $id = $st->fetchColumn();
        if ($id === false && $k !== $kind) continue;   // nothing to take off
        if ($id === false) {
            $pdo->prepare('INSERT INTO encyclopedia_tag_names (campaign_id, name, color) VALUES (?,?,?)')->execute([$cid, $name, $color]);
            $id = $pdo->lastInsertId();
        }
        $ids[$k] = (int)$id;
    }
    foreach ($ids as $k => $id) {
        if ($k === $kind) $pdo->prepare('INSERT IGNORE INTO encyclopedia_tags (entry_id, tag_id) VALUES (?,?)')->execute([$entryId, $id]);
        else $pdo->prepare('DELETE FROM encyclopedia_tags WHERE entry_id=? AND tag_id=?')->execute([$entryId, $id]);
    }
}
/** After entry $entryId's tags were saved: when it has a character and its tags now say PC or NPC (one, not both)
 * other than the character's Kind, the Kind follows them (as a change of Kind on the sheet would), if this user may
 * change that sheet; otherwise, or when neither or both are on, the tag that matches the Kind is put back. */
function character_kind_from_tags(int $cid, int $entryId, bool $isGm): void {
    $pdo = db();
    $st = $pdo->prepare('SELECT id, kind, owner_id FROM sheet_characters WHERE entry_id=? AND campaign_id=?');
    $st->execute([$entryId, $cid]);
    $c = $st->fetch();
    if (!$c) return;
    $on = [];
    foreach (CHARACTER_KIND_TAGS as $k => [$name]) {
        $t = $pdo->prepare('SELECT 1 FROM encyclopedia_tags et JOIN encyclopedia_tag_names n ON n.id=et.tag_id WHERE et.entry_id=? AND n.campaign_id=? AND n.name=?');
        $t->execute([$entryId, $cid, $name]);
        if ($t->fetchColumn()) $on[] = $k;
    }
    $kind = $c['kind'];
    $may = $isGm || ($c['owner_id'] !== null && (int)$c['owner_id'] === me()['id']);
    if (count($on) === 1 && $on[0] !== $kind && $may) {
        $kind = $on[0];
        $pdo->prepare('UPDATE sheet_characters SET kind=?, sheet_public=?, version=version+1 WHERE id=?')
            ->execute([$kind, $kind === 'pc' ? 1 : 0, $c['id']]);
    }
    character_kind_tag($cid, $entryId, $kind);
}
/** The owner a character is given, as sent: 0 for no player (GMs only), else someone in this campaign. */
function character_owner_in(int $cid, $v, bool $isGm): ?int {
    $owner = int_in($v, 0);
    if ($owner === 0) {
        if (!$isGm) fail('Only a GM can make a character with no player', 403);
        return null;
    }
    if (!member_role($cid, $owner)) fail('Pick someone in this campaign');
    return $owner;
}
/** Make character $id user $uid's active character, writing its name over their character name (a GM-only entry's
 * name never: it isn't made active), when $always or they have none yet. */
function character_make_active(int $cid, int $uid, int $id, bool $always = false): void {
    $st = db()->prepare('SELECT e.name, e.is_secret FROM sheet_characters c JOIN encyclopedia_entries e ON e.id=c.entry_id WHERE c.id=?');
    $st->execute([$id]);
    $c = $st->fetch();
    if (!$c || (int)$c['is_secret']) return;
    db()->prepare('UPDATE campaign_members SET active_character_id=?, character_name=? WHERE campaign_id=? AND user_id=?'
        . ($always ? '' : ' AND active_character_id IS NULL'))->execute([$id, $c['name'], $cid, $uid]);
}
/** Campaign $cid's main party group's id (made if there is none yet). */
function party_main_id(int $cid): int {
    return (int)party_rows($cid)[0]['id'];
}

/** The character actions of campaign $cid. */
function characters_action(string $action, int $cid): void {
    $role = role($cid);
    $isGm = $role === 'gm';
    $me = me();
    switch ($action) {
        case 'characters':
            $pics = entry_pics($cid, $isGm);
            out(['characters' => array_map(fn($c) => character_card($c, $isGm, $pics), character_rows($cid, $isGm))]);

        case 'character':
            $c = character_row($cid, int_in($_GET['id'] ?? null, 1), $isGm);
            out(character_out($c, $isGm));

        case 'character_create':
            $t = template_row(int_in(p('template_id'), 1));
            need_template_visible($t);
            $kind = p('kind', 'pc');
            if (!in_array($kind, ['pc', 'npc'], true)) fail('A character is a PC or an NPC');
            if (!$isGm && ($kind !== 'pc' || p('party') || (p('owner_id') !== null && (int)p('owner_id') !== $me['id']))) fail('Players make their own PCs', 403);
            // no owner_id: whoever makes it; 0: no player (a GM runs it)
            $owner = p('owner_id') === null ? $me['id'] : character_owner_in($cid, p('owner_id'), $isGm);
            // in the party: a player's PC starts in the main group; one with no player in this campaign joins it when the GM says so
            $party = $kind === 'pc' && $owner !== null && member_role($cid, $owner) === 'player' || $isGm && p('party') ? party_main_id($cid) : null;
            $pdo = db();
            $pdo->beginTransaction();
            // use_entry: an entry that already has the name gets the sheet (a member's character from the Members tab)
            $entryId = p('entry_id');
            if (!$entryId && p('use_entry') && ($named = entry_by_name($cid, entry_name(p('name'))))) $entryId = $named['id'];
            if ($entryId) {
                $e = entry_row($cid, int_in($entryId, 1), $role);
                // a player gives a sheet only to the entry named as their character on the Members tab
                if (!$isGm && ((int)$e['is_secret'] || mb_strtolower(trim((string)db_member_character_name($cid, $me['id']))) !== mb_strtolower($e['name'])))
                    fail('Players make their own PCs', 403);
                if (!in_array($e['category'] ?? null, [null, 'person'], true)) fail('Only a Person entry can have a character sheet');
                $chk = $pdo->prepare('SELECT 1 FROM sheet_characters WHERE entry_id=?');
                $chk->execute([$e['id']]);
                if ($chk->fetchColumn()) fail('That entry already has a character sheet', 409);
                $pdo->prepare("UPDATE encyclopedia_entries SET category='person' WHERE id=?")->execute([$e['id']]);
                $entry = (int)$e['id'];
            } else {
                $name = character_name_in($cid, p('name'), $isGm);
                $pdo->prepare('INSERT INTO encyclopedia_entries (campaign_id, name, created_by) VALUES (?,?,?)')->execute([$cid, $name, $me['id']]);
                $entry = (int)$pdo->lastInsertId();
                $pdo->prepare("UPDATE encyclopedia_entries SET category='person' WHERE id=?")->execute([$entry]);
            }
            $pdo->prepare("INSERT INTO sheet_characters (campaign_id, owner_id, template_id, entry_id, kind, party_group_id, sheet_public, template_version, layout, field_values, field_stamps, hidden)
                VALUES (?,?,?,?,?,?,?,?,?,'{}','{}','[]')")->execute([$cid, $owner, $t['id'], $entry, $kind, $party, $kind === 'pc' ? 1 : 0, $t['version'], template_layout_json((int)$t['id'])]);
            $id = (int)$pdo->lastInsertId();
            character_kind_tag($cid, $entry, $kind);
            // a player's first character is the one the rest of the app names them by
            // (and one made from the Members tab is that member's character, GM or not)
            if ($owner !== null && (p('use_entry') || member_role($cid, $owner) === 'player')) character_make_active($cid, $owner, $id);
            $pdo->commit();
            out(['ok' => true, 'character' => character_out(character_row($cid, $id, $isGm), $isGm)['character']]);

        case 'character_template_update':
            // the sheet takes its template as it is now; what no longer fits goes under Old fields, as it always has
            $c = character_row($cid, int_in(p('id'), 1), $isGm);
            if (!character_full($c, $isGm)) fail('Only its player or a GM can change this sheet', 403);
            characters_take_template('c.id=?', [$c['id']]);
            out(character_out(character_row($cid, (int)$c['id'], $isGm), $isGm));

        case 'character_field':
        case 'character_values':
            $c = character_row($cid, int_in(p('id'), 1), $isGm);
            if (!character_full($c, $isGm)) fail('Only its player or a GM can change this sheet', 403);
            $mine = $c['owner_id'] !== null && (int)$c['owner_id'] === $me['id'];
            // a stat block nobody plays is the GMs' own: its hit points are ticked from its entry's page, with no Edit first
            if (!$mine && !($c['template_kind'] === 'statblock' && $c['owner_id'] === null)) {
                $st = db()->prepare('SELECT 1 FROM sheet_presence WHERE character_id=? AND user_id=? AND editing=1 AND seen_at > NOW() - INTERVAL ' . PRESENCE_SECONDS . ' SECOND');
                $st->execute([$c['id'], $me['id']]);
                if (!$st->fetchColumn()) fail('Press Edit first', 409, 'not_editing');
            }
            $fields = sheet_fields(json_decode($c['layout'], true));
            $caps = sheet_caps(json_decode($c['layout'], true), $c['pip_caps']);
            // one field as it is typed, or (values) many at once, as an import fills them: all of them fit, or none is kept
            $in = $action === 'character_field' ? [(string)p('key') => p('value')] : p('values');
            if (!is_array($in) || !$in || array_is_list($in) || count($in) > SHEET_LIMITS['fields']) fail('Send the values by field key');
            $set = [];
            foreach ($in as $key => $raw) {
                $key = (string)$key;
                if (!isset($fields[$key])) fail('This sheet has no such field');
                [$ok, $set[$key]] = sheet_value($fields[$key][0], $raw);
                if (!$ok) fail("That doesn't fit the field " . $fields[$key][0]['label']);
                if (isset($caps[$key]) && $set[$key] > $caps[$key]) fail("{$c['name']} has {$caps[$key]} of {$fields[$key][0]['label']} at most. Change it with Track maximums");
            }
            $pdo = db();
            $pdo->beginTransaction();
            $stored = json_decode($c['field_values'], true) ?: [];
            $stamp = (int)floor(microtime(true) * 1000);
            foreach ($set as $key => $value) {
                $path = '$."' . $key . '"';
                // a value kept from before a template change, which no longer fits this field, stays among the old fields
                if (array_key_exists($key, $stored) && (!sheet_value($fields[$key][0], $stored[$key])[0] || sheet_stale_list($fields[$key][0], $stored[$key]))) {
                    for ($n = 1, $keep = "$key~old"; array_key_exists($keep, $stored); $keep = "$key~old" . ++$n);
                    $pdo->prepare('UPDATE sheet_characters SET field_values=JSON_SET(field_values, ?, JSON_EXTRACT(field_values, ?)) WHERE id=?')
                        ->execute(['$."' . $keep . '"', $path, $c['id']]);
                    $stored[$keep] = true;
                }
                $pdo->prepare('UPDATE sheet_characters SET field_values=JSON_SET(field_values, ?, CAST(? AS JSON)), field_stamps=JSON_SET(field_stamps, ?, JSON_ARRAY(?, ?)) WHERE id=?')
                    ->execute([$path, json_encode($value, JSON_UNESCAPED_UNICODE), $path, $me['id'], $stamp, $c['id']]);
            }
            $pdo->commit();
            out($action === 'character_field' ? ['ok' => true, 'value' => reset($set)] : ['ok' => true, 'count' => count($set)]);

        case 'character_save':
            $c = character_row($cid, int_in(p('id'), 1), $isGm);
            if (!character_full($c, $isGm)) fail('Only its player or a GM can change this sheet', 403);
            $set = [];
            $args = [];
            $renamed = false;
            $handed = null;
            if (p('name') !== null) {
                $name = character_name_in($cid, p('name'), $isGm, (int)$c['entry_id']);
                $renamed = $name !== $c['name'];
            }
            $kind = p('kind', $c['kind']);
            if (!in_array($kind, ['pc', 'npc'], true)) fail('A character is a PC or an NPC');
            if ($kind !== $c['kind']) {
                array_push($set, 'kind=?', 'sheet_public=?');
                array_push($args, $kind, $kind === 'pc' ? 1 : (p('sheet_public') ? 1 : 0));
            } elseif (p('sheet_public') !== null) {
                $set[] = 'sheet_public=?';
                $args[] = p('sheet_public') ? 1 : 0;
            }
            $toPlayer = $c['owner_role'] === 'player';
            if (p('owner_id') !== null) {
                $owner = character_owner_in($cid, p('owner_id'), $isGm);
                $to = $owner === null ? null : member_role($cid, $owner);
                if (!$isGm && $to !== 'gm' && $owner !== $me['id']) fail('You can hand your sheet to a GM; only a GM can give it to another player', 403);
                $set[] = 'owner_id=?';
                $args[] = $owner;
                $handed = $owner ?? 0;
                $toPlayer = $to === 'player';
                // handed to a new player, it travels with the main group unless it was in one already
                if (p('party') === null && $toPlayer && $c['party_group_id'] === null && $owner !== ($c['owner_id'] !== null ? (int)$c['owner_id'] : null)) {
                    $set[] = 'party_group_id=?';
                    $args[] = party_main_id($cid);
                }
            }
            // in the party: every character travels in a party group of its own (Party → Groups moves it); this ticks it in,
            // to the main group, or out
            if (p('party') !== null && !$isGm) fail('Only a GM can say who travels with the party', 403);
            if (p('party') !== null) {
                $set[] = 'party_group_id=?';
                $args[] = !p('party') ? null : ($c['party_group_id'] !== null ? (int)$c['party_group_id'] : party_main_id($cid));
            }
            if (p('hidden') !== null) {
                if ($c['owner_id'] !== null && (int)$c['owner_id'] !== $me['id']) fail('Only its player can hide or show parts of their sheet', 403);
                $h = p('hidden');
                if (!is_array($h) || !array_is_list($h) || count($h) > 1100) fail('Send the hidden fields as a list');
                $known = [];
                foreach (json_decode($c['layout'], true)['sections'] as $s) { $known[$s['key']] = true; foreach ($s['fields'] as $f) $known[$f['key']] = true; }
                $set[] = 'hidden=?';
                // a key kept from before a template change stays, so a field the template brings back is still hidden
                foreach (json_decode($c['hidden'], true) ?: [] as $k) $known[$k] = true;
                $args[] = json_encode(array_values(array_unique(array_filter($h, fn($k) => is_string($k) && isset($known[$k])))));
            }
            // pip_caps: {field key: how many of its pips this character has, or null for all of them}, merged into what is set
            $clamp = [];
            if (p('pip_caps') !== null) {
                $in = p('pip_caps');
                if (!is_array($in) || ($in && array_is_list($in)) || count($in) > SHEET_LIMITS['fields']) fail('Send the track maximums by field key');
                $layout = json_decode($c['layout'], true);
                $fields = sheet_fields($layout);
                $caps = sheet_caps($layout, $c['pip_caps']);
                foreach ($in as $k => $n) {
                    $k = (string)$k;
                    $f = $fields[$k][0] ?? null;
                    if (!$f || $f['type'] !== 'pips') fail('This sheet has no such track');
                    if ($n === null || $n === $f['count']) { unset($caps[$k]); continue; }
                    if (!is_int($n) || $n < 0 || $n > $f['count']) fail("{$f['label']} has 0 to {$f['count']} available");
                    $caps[$k] = $n;
                }
                $set[] = 'pip_caps=?';
                $args[] = $caps ? json_encode((object)$caps) : null;
                // a track already ticked past its new maximum comes down to it
                $stored = json_decode($c['field_values'], true) ?: [];
                foreach ($caps as $k => $n) if (is_int($stored[$k] ?? null) && $stored[$k] > $n) $clamp[$k] = $n;
            }
            $pdo = db();
            $pdo->beginTransaction();
            $st = $pdo->prepare('UPDATE sheet_characters SET ' . implode(', ', array_merge($set, ['version=version+1'])) . ' WHERE id=? AND version=?');
            $st->execute(array_merge($args, [$c['id'], int_in(p('version'), 1)]));
            if (!$st->rowCount()) { $pdo->rollBack(); fail('Someone changed this sheet\'s settings after you opened it. Reload it and try again', 409, 'stale'); }
            $stamp = (int)floor(microtime(true) * 1000);
            foreach ($clamp as $k => $n) {
                $path = '$."' . $k . '"';
                $pdo->prepare('UPDATE sheet_characters SET field_values=JSON_SET(field_values, ?, CAST(? AS JSON)), field_stamps=JSON_SET(field_stamps, ?, JSON_ARRAY(?, ?)) WHERE id=?')
                    ->execute([$path, (string)$n, $path, $me['id'], $stamp, $c['id']]);
            }
            if ($handed !== null) {
                $pdo->prepare('UPDATE campaign_members SET active_character_id=NULL WHERE active_character_id=? AND user_id<>?')->execute([$c['id'], $handed]);
                if ($handed && member_role($cid, $handed) === 'player') character_make_active($cid, $handed, (int)$c['id']);
            }
            if ($renamed) {
                $pdo->prepare('UPDATE encyclopedia_entries SET name=?' . entry_bump() . ' WHERE id=?')->execute([$name, $c['entry_id']]);
                character_names_sync((int)$c['entry_id']);
            }
            if ($kind !== $c['kind']) character_kind_tag($cid, (int)$c['entry_id'], $kind);
            $pdo->commit();
            out(['ok' => true, 'character' => character_out(character_row($cid, (int)$c['id'], $isGm), $isGm)['character']]);

        case 'character_portrait': // file_id: one of the pictures on the character's entry; 0 goes back to the entry's first
            $c = character_row($cid, int_in(p('id'), 1), $isGm);
            if (!character_full($c, $isGm)) fail('Only its player or a GM can change this sheet', 403);
            $file = int_in(p('file_id', 0), 0);
            if ($file) {
                $st = db()->prepare("SELECT id FROM attachments WHERE id=? AND campaign_id=? AND parent_type='encyclopedia' AND parent_id=?
                    AND (kind='image' OR (kind='embed' AND embed_src IS NOT NULL))" . ($isGm ? '' : ' AND is_secret=0'));
                $st->execute([$file, $cid, $c['entry_id']]);
                if (!$st->fetchColumn()) fail('Pick one of the pictures on this character\'s Encyclopedia entry', 404);
            }
            db()->prepare('UPDATE sheet_characters SET portrait_id=? WHERE id=?')->execute([$file ?: null, $c['id']]);
            out(['ok' => true, 'character' => character_out(character_row($cid, (int)$c['id'], $isGm), $isGm)['character']]);

        case 'character_delete':
            $c = character_row($cid, int_in(p('id'), 1), $isGm);
            if (!character_full($c, $isGm)) fail('Only its player or a GM can delete this sheet', 403);
            $pdo = db();
            $pdo->beginTransaction();
            $pdo->prepare('UPDATE campaign_members SET active_character_id=NULL WHERE active_character_id=?')->execute([$c['id']]);
            $pdo->prepare('DELETE FROM shift_actions WHERE campaign_id=? AND character_id=?')->execute([$cid, $c['id']]);   // its At the Table actions
            foreach (['party_gear', 'holdings', 'party_funds'] as $t)   // its own holdings (its sheet's Holdings page); storage and tags go with them
                $pdo->prepare("DELETE FROM $t WHERE campaign_id=? AND character_id=?")->execute([$cid, $c['id']]);
            $pdo->prepare('DELETE FROM sheet_characters WHERE id=?')->execute([$c['id']]);
            $pdo->commit();
            out(['ok' => true]);

        case 'character_presence':
            $c = character_row($cid, int_in(p('id'), 1), $isGm);
            $mine = $c['owner_id'] !== null && (int)$c['owner_id'] === $me['id'];
            $editing = p('editing') && $isGm && !$mine ? 1 : 0;
            $pdo = db();
            $pdo->prepare('DELETE FROM sheet_presence WHERE character_id=? AND seen_at < NOW() - INTERVAL 60 SECOND')->execute([$c['id']]);
            $pdo->prepare('INSERT INTO sheet_presence (character_id, user_id, seen_at, editing) VALUES (?,?,NOW(),?)
                ON DUPLICATE KEY UPDATE seen_at=NOW(), editing=VALUES(editing)')->execute([$c['id'], $me['id'], $editing]);
            $st = $pdo->prepare("SELECT " . AUTHOR_SQL . " AS name, COALESCE(m.role, 'gm') AS role, s.editing
                FROM sheet_presence s JOIN users u ON u.id=s.user_id LEFT JOIN campaign_members m ON m.campaign_id=? AND m.user_id=s.user_id
                WHERE s.character_id=? AND s.user_id<>? AND s.seen_at > NOW() - INTERVAL " . PRESENCE_SECONDS . ' SECOND ORDER BY name');
            $st->execute([$cid, $c['id'], $me['id']]);
            $viewers = array_map(fn($v) => ['name' => $v['name'], 'role' => $v['role'], 'editing' => (bool)(int)$v['editing']], $st->fetchAll());
            $now = (int)floor(microtime(true) * 1000);
            $changes = [];
            $since = p('since');
            $full = character_full($c, $isGm);
            if ($since !== null && ($full || $c['kind'] === 'pc' || (int)$c['sheet_public'])) {
                $since = (int)$since;
                $layout = json_decode($c['layout'], true);
                $values = sheet_visible($layout, json_decode($c['field_values'], true) ?: [], json_decode($c['hidden'], true) ?: [], $full);
                $by = [];
                foreach (json_decode($c['field_stamps'], true) ?: [] as $k => [$uid, $ms]) {
                    if ($ms <= $since || (int)$uid === $me['id'] || !array_key_exists($k, $values)) continue;
                    if (!isset($by[$uid])) {
                        $n = $pdo->prepare("SELECT " . AUTHOR_SQL . " FROM users u LEFT JOIN campaign_members m ON m.campaign_id=? AND m.user_id=u.id WHERE u.id=?");
                        $n->execute([$cid, $uid]);
                        $by[$uid] = (string)$n->fetchColumn();
                    }
                    $changes[$k] = ['value' => $values[$k], 'by' => $by[$uid]];
                }
            }
            out(['viewers' => $viewers, 'changes' => (object)$changes, 'stamp' => (string)$now]);

        case 'member_link_character':
            // A member's character from the Members tab, matched up with a sheet: the character becomes theirs (a GM
            // can link anyone's; a player only a sheet they already play) and their active character, named by it.
            $uid = int_in(p('user_id', $me['id']), 1);
            if ($uid !== $me['id'] && !$isGm) fail('Only a GM can link someone else\'s character', 403);
            $to = member_role($cid, $uid) ?? fail('Pick someone in this campaign', 404);
            $c = character_row($cid, int_in(p('character_id'), 1), $isGm);
            if (!$isGm && (int)$c['owner_id'] !== $me['id']) fail('Pick one of your own characters', 403);
            if ((int)$c['entry_secret']) fail("A GM-only character can't be someone's character", 409);
            $main = $to === 'player' ? party_main_id($cid) : null;   // before the transaction: it may make the main group
            $pdo = db();
            $pdo->beginTransaction();
            if ((int)$c['owner_id'] !== $uid) {
                // a player's character travels with the main group unless it was in one already
                $pdo->prepare('UPDATE sheet_characters SET owner_id=?, party_group_id=' . ($to === 'player' ? 'COALESCE(party_group_id, ?)' : 'party_group_id') . ', version=version+1 WHERE id=?')
                    ->execute($to === 'player' ? [$uid, $main, $c['id']] : [$uid, $c['id']]);
                $pdo->prepare('UPDATE campaign_members SET active_character_id=NULL WHERE active_character_id=? AND user_id<>?')->execute([$c['id'], $uid]);
            }
            character_make_active($cid, $uid, (int)$c['id'], true);
            $pdo->commit();
            out(['ok' => true, 'character' => character_card(character_row($cid, (int)$c['id'], $isGm), $isGm)]);

        case 'member_active_character':
            $id = p('character_id');
            if ($id === null) {
                db()->prepare('UPDATE campaign_members SET active_character_id=NULL WHERE campaign_id=? AND user_id=?')->execute([$cid, $me['id']]);
                out(['ok' => true]);
            }
            $c = character_row($cid, int_in($id, 1), $isGm);
            if ($c['owner_id'] === null || (int)$c['owner_id'] !== $me['id']) fail('Pick one of your own characters', 403);
            if ((int)$c['entry_secret']) fail("A GM-only character can't be your active character", 409);
            db()->prepare('UPDATE campaign_members SET active_character_id=?, character_name=? WHERE campaign_id=? AND user_id=?')
                ->execute([$c['id'], $c['name'], $cid, $me['id']]);
            out(['ok' => true]);
    }
}
/** A template's layout as stored. */
function template_layout_json(int $id): string {
    $st = db()->prepare('SELECT layout FROM sheet_templates WHERE id=?');
    $st->execute([$id]);
    return (string)$st->fetchColumn();
}
/** What stays hidden when a sheet moves from layout $old to $new: every key it had, and each field of a hidden section
 * that now sits in another section (a section hides its fields only while they are in it). */
function sheet_hidden_carry(array $old, array $new, array $hidden): array {
    $h = array_fill_keys(array_filter($hidden, 'is_string'), true);
    $in = [];
    foreach ($new['sections'] ?? [] as $s) foreach ($s['fields'] as $f) $in[$f['key']] = $s['key'];
    foreach ($old['sections'] ?? [] as $s) {
        if (!isset($h[$s['key']])) continue;
        foreach ($s['fields'] as $f) if (isset($in[$f['key']]) && $in[$f['key']] !== $s['key']) $h[$f['key']] = true;
    }
    return array_slice(array_map('strval', array_keys($h)), 0, 1100);
}
/** Move characters onto their template's layout as it is now. A sheet keeps its own copy of the layout, so a change to
 * a template reaches it only here: when its player or a GM asks (character_template_update), or when the template's
 * author saves it, for the sheets that author plays or runs. $where picks the characters (of sheet_characters c). */
function characters_take_template(string $where, array $args): int {
    $st = db()->prepare("SELECT c.id, c.hidden, COALESCE(c.layout, t.layout) AS layout, t.layout AS tlayout, t.version AS tversion
        FROM sheet_characters c JOIN sheet_templates t ON t.id=c.template_id WHERE $where");
    $st->execute($args);
    $up = db()->prepare('UPDATE sheet_characters SET layout=?, template_version=?, hidden=? WHERE id=?');
    $n = 0;
    foreach ($st->fetchAll() as $c) {
        $hidden = sheet_hidden_carry(json_decode($c['layout'], true) ?: [], json_decode($c['tlayout'], true) ?: [], json_decode($c['hidden'], true) ?: []);
        $up->execute([$c['tlayout'], $c['tversion'], json_encode($hidden), $c['id']]);
        $n++;
    }
    return $n;
}
/** A character in full as this member may see it, with its values reconciled against its own copy of its template. */
function character_out(array $c, bool $isGm): array {
    $full = character_full($c, $isGm);
    $layout = json_decode($c['layout'], true);
    [$values, $old] = sheet_reconcile($layout, json_decode($c['field_values'], true) ?: []);
    $hidden = json_decode($c['hidden'], true) ?: [];
    $card = character_card($c, $isGm, entry_pics((int)$c['campaign_id'], $isGm));
    $changed = (int)$c['template_version'] !== (int)$c['tversion'];
    // the rest of the party isn't told which fields and sections are hidden, or that they exist
    if (!$full) foreach ($layout['sections'] as $i => $sec) {
        if (in_array($sec['key'], $hidden, true)) { unset($layout['sections'][$i]); continue; }
        $layout['sections'][$i]['fields'] = array_values(array_filter($sec['fields'], fn($f) => !in_array($f['key'], $hidden, true)));
    }
    $layout['sections'] = array_values($layout['sections']);
    $out = $card + ['layout' => $layout, 'values' => $card['sheet_visible'] ? (object)sheet_visible($layout, $values, $hidden, $full) : null,
        'old' => $full ? $old : [], 'pip_caps' => (object)($card['sheet_visible'] ? sheet_caps($layout, $c['pip_caps']) : [])];
    if ($full) $out['hidden'] = $hidden;
    return ['character' => $out, 'template_changed' => $full && $changed];
}

// ---------- The starter library: db/starter-templates/<starter_key>.json, loaded by a site admin ----------

const STARTER_DIR = __DIR__ . '/../db/starter-templates';
/** Every starter file, as starter_key => its decoded contents, in file-name order. */
function starter_files(): array {
    $out = [];
    foreach (glob(STARTER_DIR . '/*.json') ?: [] as $f) {
        $key = basename($f, '.json');
        if (!preg_match('/^[a-z0-9][a-z0-9-]{0,74}$/', $key)) continue;
        $t = json_decode((string)file_get_contents($f), true);
        if (is_array($t)) $out[$key] = $t;
    }
    ksort($out);
    return $out;
}
/** Admins: add the starter files that aren't in the library yet and update the ones that changed. */
function starter_templates_load(): void {
    need_admin();
    $added = $updated = $unchanged = 0;
    $pdo = db();
    $pdo->beginTransaction();
    foreach (starter_files() as $key => $t) {
        $name = trim((string)($t['name'] ?? ''));
        $game = trim((string)($t['game'] ?? ''));
        if ($name === '' || $game === '') { $pdo->rollBack(); fail("The starter file $key.json needs a name and a game"); }
        $edition = mb_substr(trim((string)($t['edition'] ?? '')), 0, 60);
        $kind = ($t['kind'] ?? 'sheet') === 'statblock' ? 'statblock' : 'sheet';
        $diceGame = $kind === 'statblock' && in_array($t['dice_game'] ?? null, DICE_GAMES, true) ? $t['dice_game'] : null;
        $layout = json_encode(sheet_layout_in($t['layout'] ?? null, $kind === 'statblock'), JSON_UNESCAPED_UNICODE);
        $st = $pdo->prepare('SELECT id, name, game, edition, kind, dice_game, layout FROM sheet_templates WHERE starter_key=?');
        $st->execute([$key]);
        $row = $st->fetch();
        if (!$row) {
            $pdo->prepare('INSERT INTO sheet_templates (name, game, edition, kind, dice_game, author_id, layout, is_listed, starter_key) VALUES (?,?,?,?,?,NULL,?,1,?)')
                ->execute([mb_substr($name, 0, 150), mb_substr($game, 0, 100), $edition, $kind, $diceGame, $layout, $key]);
            $added++;
        } elseif ([$row['name'], $row['game'], (string)$row['edition'], $row['kind'], $row['dice_game']] !== [$name, $game, $edition, $kind, $diceGame] || json_decode($row['layout'], true) !== json_decode($layout, true)) {
            $pdo->prepare('UPDATE sheet_templates SET name=?, game=?, edition=?, kind=?, dice_game=?, layout=?, version=version+1 WHERE id=?')
                ->execute([mb_substr($name, 0, 150), mb_substr($game, 0, 100), $edition, $kind, $diceGame, $layout, $row['id']]);
            $updated++;
        } else $unchanged++;
    }
    $pdo->commit();
    out(['ok' => true, 'added' => $added, 'updated' => $updated, 'unchanged' => $unchanged]);
}
/** For the About page, signed in or not: each starter template's game and the sheet it was built from. */
function starter_sources(): void {
    $out = [];
    foreach (starter_files() as $t) {
        $s = is_array($t['source'] ?? null) ? $t['source'] : [];
        $out[] = ['game' => (string)($t['game'] ?? ''), 'edition' => (string)($t['edition'] ?? ''), 'statblock' => ($t['kind'] ?? '') === 'statblock',
            'source' => ['title' => (string)($s['title'] ?? ''), 'owner' => (string)($s['owner'] ?? ''), 'url' => (string)($s['url'] ?? ''),
                'licence' => isset($s['licence']) && is_string($s['licence']) ? $s['licence'] : null]];
    }
    out(['starters' => $out]);
}

// ---------- Request a game: people ask for a starter sheet, the site admin sees the counts ----------

/** A game's name as the requests are grouped by it: lower case, spaces squeezed. */
function game_request_key(string $game): string {
    return mb_strtolower(trim((string)preg_replace('/\s+/u', ' ', $game)));
}
/** The games asked for, most asked first: the name most of them typed, how many asked, who, and when last. */
function game_requests_list(): array {
    $rows = db()->query('SELECT r.game, r.game_key, r.created_at, ' . user_name_sql() . ' AS who
        FROM game_requests r JOIN users u ON u.id=r.user_id ORDER BY r.created_at')->fetchAll();
    $by = [];
    foreach ($rows as $r) {
        $g = &$by[$r['game_key']];
        $g ??= ['key' => $r['game_key'], 'names' => [], 'count' => 0, 'who' => [], 'first' => $r['created_at'], 'last' => $r['created_at']];
        $g['names'][$r['game']] = ($g['names'][$r['game']] ?? 0) + 1;
        $g['count']++;
        $g['who'][] = (string)$r['who'];
        $g['last'] = $r['created_at'];
        unset($g);
    }
    $out = array_map(function ($g) {
        arsort($g['names']);
        $g['game'] = (string)array_key_first($g['names']);
        unset($g['names']);
        return $g;
    }, array_values($by));
    usort($out, fn($a, $b) => $b['count'] <=> $a['count'] ?: strcmp($b['last'], $a['last']));
    return $out;
}

function game_requests_action(string $action): void {
    $me = me();
    switch ($action) {
        case 'game_request':
            if (site_setting('game_requests_off') === '1') fail('Game requests are turned off just now', 403, 'requests_off');
            $game = trim((string)preg_replace('/\s+/u', ' ', (string)str_in(p('game'), 100, false)));
            if (mb_strlen($game) < 2) fail('Type the name of the game');
            rate_limit('game_request', (string)$me['id'], 10, 86400, 1, 'That is a lot of requests for one day. Try again tomorrow');
            $st = db()->prepare('INSERT IGNORE INTO game_requests (user_id, game, game_key) VALUES (?,?,?)');
            $st->execute([$me['id'], $game, game_request_key($game)]);
            out(['ok' => true, 'already' => !$st->rowCount()]);
        case 'game_requests':
            need_admin();
            out(['requests' => game_requests_list(), 'off' => site_setting('game_requests_off') === '1']);
        case 'game_requests_clear':
            need_admin();
            $key = game_request_key((string)str_in(p('key'), 100, false));
            $st = db()->prepare('DELETE FROM game_requests WHERE game_key=?');
            $st->execute([$key]);
            out(['ok' => true, 'cleared' => $st->rowCount()]);
        case 'site_setting_save':
            need_admin();
            $name = (string)str_in(p('name'), 60, false);
            if (!array_key_exists($name, SITE_SETTINGS)) fail('No such setting');
            $value = (string)str_in(is_bool(p('value')) ? (p('value') ? '1' : '0') : p('value'), 2000);
            db()->prepare('INSERT INTO site_settings (name, value) VALUES (?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)')->execute([$name, $value]);
            out(['ok' => true, 'name' => $name, 'value' => $value]);
    }
}
