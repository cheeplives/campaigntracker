<?php
/**
 * The Encyclopedia: entries, their aliases, tags and categories, and the words the Feature Highlighter was told to ignore.
 * Helpers for the actions in api/index.php's switch, which say who may use them in api/actions.php.
 */
declare(strict_types=1);

// ---------- the Encyclopedia ----------
// Entries are the people, places, items and the like that turn up in play. Every member reads the entries that
// aren't secret and can add them and write their Public notes; GM notes, secret entries and deleting other people's
// entries are for GMs. The Feature Highlighter (static/encyclopedia.js) runs in the browser and offers new names
// after each save; the words someone turns down are kept per campaign, one list for the GMs and one for the players.

/** SQL to add to an UPDATE of an entry's name or notes, so a copy opened before it is refused when saved (entry_save). */
function entry_bump(): string { return ', version=version+1'; }

/** A Category as sent: one of ENTRY_CATEGORIES, or null for none. */
function category_in($v): ?string {
    $c = mb_strtolower(trim((string)$v));
    if ($c === '') return null;
    if (!in_array($c, ENTRY_CATEGORIES, true)) fail('Pick a Category: ' . implode(', ', ENTRY_CATEGORIES));
    return $c;
}
/** The fields each Category's entries have in their facts box, where the campaign hasn't set its own (settings
 * entry_fields): [label] or [label, the choices its list offers]. Any field takes any text; the choices are offered. */
const ENTRY_FIELD_DEFAULTS = [
    'location' => [['Type'], ['Region'], ['Ruler'], ['Population']],
    'person' => [['Role'], ['Ancestry'], ['Affiliation'], ['Status', ['Alive', 'Dead', 'Missing', 'Unknown']], ['Home']],
    'item' => [['Type'], ['Owner'], ['Value']],
    'group' => [['Type'], ['Leader'], ['Base'], ['Goal']],
    'vehicle' => [['Type'], ['Owner'], ['Crew']],
    'quest' => [['Status', ['Rumoured', 'Active', 'Done', 'Failed', 'Abandoned']], ['Given by'], ['Reward'], ['Deadline']],
];
const ENTRY_FIELDS_MAX = 12;       // fields a Category may have
const ENTRY_FACT_MAX = 200;        // characters in one fact
/** A field's key in facts_json: its label in lower case, anything but letters and digits as _. */
function entry_field_key(string $label): string {
    return mb_substr(trim((string)preg_replace('/[^\p{L}\p{N}]+/u', '_', mb_strtolower($label)), '_'), 0, 40);
}
/** Every Category's fields for a campaign with these settings: category => [{key, label, options, gm}]. A Category the
 * settings list (even as []) uses that list; any other, the built-in one. Whatever the settings hold is read with
 * care, since a GM's page saves them as it likes: odd entries are left out, never an error. */
function entry_fields(?array $settings): array {
    $set = is_array($settings['entry_fields'] ?? null) ? $settings['entry_fields'] : [];
    $out = [];
    foreach (ENTRY_CATEGORIES as $cat) {
        $list = is_array($set[$cat] ?? null) ? $set[$cat]
            : array_map(fn($d) => ['label' => $d[0], 'options' => $d[1] ?? []], ENTRY_FIELD_DEFAULTS[$cat] ?? []);
        $fields = [];
        foreach ($list as $f) {
            if (!is_array($f) || !is_string($f['label'] ?? null)) continue;
            $label = mb_substr(trim((string)preg_replace('/\s+/u', ' ', $f['label'])), 0, 40);
            $key = entry_field_key($label);
            if ($key === '' || isset($fields[$key]) || count($fields) >= ENTRY_FIELDS_MAX) continue;
            $opts = [];
            foreach (is_array($f['options'] ?? null) ? $f['options'] : [] as $o) {
                $o = is_string($o) ? mb_substr(trim($o), 0, 40) : '';
                if ($o !== '' && !in_array($o, $opts, true) && count($opts) < 12) $opts[] = $o;
            }
            $fields[$key] = ['key' => $key, 'label' => $label, 'options' => $opts, 'gm' => !empty($f['gm'])];
        }
        $out[$cat] = array_values($fields);
    }
    return $out;
}
/** This campaign's fields, read once a request. */
function campaign_entry_fields(int $cid): array {
    static $memo = [];
    return $memo[$cid] ??= entry_fields(dec(campaign_row($cid)['settings_json']));
}
/** An entry's facts as this member sees them: its Category's fields that have something in them, GM-only ones for GMs. */
function facts_out(?string $json, ?string $cat, array $fields, bool $isGm): object {
    $have = dec($json);
    $out = [];
    foreach ($fields[$cat ?? ''] ?? [] as $f) {
        $v = is_array($have) ? ($have[$f['key']] ?? null) : null;
        if (is_string($v) && $v !== '' && ($isGm || !$f['gm'])) $out[$f['key']] = $v;
    }
    return (object)$out;
}
/** The facts to store from what a save sent: each field of the entry's Category that was sent, and that this member
 * may change, is set (or cleared when blank); GM-only fields a player can't see, and facts kept from another Category, stay as they were. */
function facts_in($sent, ?string $cat, array $fields, bool $isGm, ?string $oldJson): ?string {
    if ($sent !== null && !is_array($sent)) fail('Expected an object of facts');
    $have = dec($oldJson);
    $have = is_array($have) ? array_filter($have, 'is_string') : [];
    foreach ($fields[$cat ?? ''] ?? [] as $f) {
        if (($f['gm'] && !$isGm) || !is_array($sent) || !array_key_exists($f['key'], $sent)) continue;
        $v = mb_substr(trim((string)preg_replace('/\s+/u', ' ', (string)str_in($sent[$f['key']] ?? '', 1000, false))), 0, ENTRY_FACT_MAX);
        if ($v === '') unset($have[$f['key']]); else $have[$f['key']] = $v;
    }
    return $have ? json_encode($have, JSON_UNESCAPED_UNICODE) : null;
}
/** The Encyclopedia's tags plus any starter tag the campaign hasn't used yet (id null), by name. */
function entry_tags(int $cid): array {
    $st = db()->prepare('SELECT id, name, color FROM encyclopedia_tag_names WHERE campaign_id=?');
    $st->execute([$cid]);
    $tags = [];
    foreach ($st->fetchAll() as $t) $tags[mb_strtolower($t['name'])] = ['id' => (int)$t['id'], 'name' => $t['name'], 'color' => $t['color']];
    foreach (ENTRY_STARTER_TAGS as $name => $color) $tags[mb_strtolower($name)] ??= ['id' => null, 'name' => $name, 'color' => $color];
    $tags = array_values($tags);
    usort($tags, fn($a, $b) => strcasecmp($a['name'], $b['name']));
    return $tags;
}
/** Every entry this member may see, short: what the browser needs to link names and to know which are new. */
function entry_index(int $cid, bool $isGm, array $tokens = []): array {
    // Only the start of the notes, for the 140-character preview: every campaign load reads this, so not the whole
    // Encyclopedia's text. A player's blank test needs to know whether anything outside the GM's paragraphs is there,
    // which the start shows unless it is all secret; then the rest decides, in SQL.
    $st = db()->prepare("SELECT id, name, category, facts_json, aliases_json, LEFT(notes, " . ENTRY_PREVIEW_READ . ") AS notes,
        CHAR_LENGTH(notes) > " . ENTRY_PREVIEW_READ . " AS cut, is_secret, (COALESCE(notes, '') = '' AND " . ($isGm ? "COALESCE(gm_notes, '') = ''" : '1') . ') AS blank
        FROM encyclopedia_entries WHERE campaign_id=?' . ($isGm ? '' : ' AND is_secret=0') . ' ORDER BY name');
    $st->execute([$cid]);
    $pics = entry_pics($cid, $isGm);
    $fields = campaign_entry_fields($cid);
    return array_map(fn($e) => ['id' => (int)$e['id'], 'name' => $e['name'], 'category' => $e['category'], 'facts' => $f = facts_out($e['facts_json'], $e['category'], $fields, $isGm), 'aliases' => entry_aliases($e), 'is_secret' => (bool)$e['is_secret'],
        // nothing written and no facts: a quest with only its Status isn't blank
        'blank' => !(array)$f && ((bool)$e['blank'] || (!$isGm && !(int)$e['cut'] && rich_open($e['notes']) === '')), 'preview' => entry_preview(rich_for(entry_head($e['notes'], (bool)(int)$e['cut'], $isGm), $isGm)),
        'pic' => $pics[(int)$e['id']] ?? null, 'token_url' => $tokens[(int)$e['id']] ?? null], $st->fetchAll());
}
/** Each entry's first picture this member may see, as entry id => its file URL, for the picture on its links' tooltips. */
function entry_pics(int $cid, bool $isGm): array {
    $st = db()->prepare("SELECT p.parent_id, p.id, p.frame_x, p.frame_y, p.frame_zoom FROM attachments p JOIN (SELECT MIN(a.id) AS id FROM attachments a
        WHERE a.campaign_id=? AND a.parent_type='encyclopedia' AND (a.kind='image' OR (a.kind='embed' AND a.embed_src IS NOT NULL))"
        . ($isGm ? '' : ' AND a.is_secret=0') . ' GROUP BY a.parent_id) f ON f.id=p.id');
    $st->execute([$cid]);
    $out = [];
    foreach ($st->fetchAll() as $r) $out[(int)$r['parent_id']] = pic_url($cid, (int)$r['id'], $r);
    return $out;
}
/** An entry row's aliases as a list. */
function entry_aliases(array $e): array {
    $a = dec($e['aliases_json'] ?? null);
    return is_array($a) ? array_values(array_filter($a, 'is_string')) : [];
}
/** How much of an entry's notes entry_index() reads for its preview. */
const ENTRY_PREVIEW_READ = 4000;
/** The start of stored rich text, read only so far: a tag or entity the cut runs through is dropped, and so is a
 * half-read secret paragraph, which mustn't be half shown. */
function entry_head(?string $html, bool $cut, bool $isGm): ?string {
    if (!$cut || $html === null) return $html;
    $lt = strrpos($html, '<');
    if ($lt !== false && $lt > (int)strrpos($html, '>')) $html = substr($html, 0, $lt);
    $html = preg_replace('/&#?[a-z0-9]*$/i', '', $html);
    $html = mb_strcut($html, 0, strlen($html), 'UTF-8');   // nor half a character
    if ($isGm) return $html;
    // an <aside> left open by the cut is a GM paragraph whose end wasn't read: drop it, as rich_open() can't see it
    $open = strrpos($html, '<aside');
    if ($open !== false && strpos($html, '</aside>', $open) === false) $html = substr($html, 0, $open);
    return $html;
}
/** The first line or so of an entry's Public notes, for the tooltip on its links. */
function entry_preview(?string $html): string {
    $t = preg_replace('/\s+/u', ' ', rich_html_plain((string)$html));
    return mb_strlen($t) > 140 ? rtrim(mb_substr($t, 0, 139)) . '…' : $t;
}
/** Aliases as sent ([names]) checked and stored as JSON, or null for none. $ownName and $ownId are left out of the clash check. */
function aliases_in($list, int $cid, string $ownName, ?int $ownId): ?string {
    if ($list === null) return null;
    if (!is_array($list) || count($list) > 30) fail('Send up to 30 other names');
    $out = []; $seen = [mb_strtolower($ownName) => true];
    foreach ($list as $a) {
        $n = entry_name($a);
        $k = mb_strtolower($n);
        if (isset($seen[$k])) continue;
        $seen[$k] = true;
        $same = entry_named($cid, $n);
        if ($same && (int)$same['id'] !== $ownId) {
            // a player isn't told which GM-only entry has the name, or that one does beyond "taken"
            if ((int)($same['is_secret'] ?? 0) && role($cid) !== 'gm') secret_name_taken($cid);
            fail("\"$n\" is already a name of \"{$same['name']}\"", 409);
        }
        $out[] = $n;
    }
    return $out ? json_encode($out, JSON_UNESCAPED_UNICODE) : null;
}
/** Which list of turned-down words this member uses: the GMs' or the players'. */
function ignore_scope(string $role): string { return $role === 'gm' ? 'gm' : 'player'; }
function ignored_terms(int $cid, string $role): array {
    $st = db()->prepare('SELECT term FROM encyclopedia_ignored WHERE campaign_id=? AND scope=? ORDER BY term');
    $st->execute([$cid, ignore_scope($role)]);
    return $st->fetchAll(PDO::FETCH_COLUMN);
}
/** An entry's name or a word to ignore, as sent: trimmed, spaces run together, 1–150 characters. */
function entry_name($v): string {
    $n = trim(preg_replace('/\s+/u', ' ', (string)str_in($v, 400, false)) ?? '');
    if ($n === '') fail('Give the entry a name');
    if (mb_strlen($n) > 150) fail('Names are 150 characters at most');
    return $n;
}
/** An entry of campaign $cid this member may see, or fail. */
function entry_row(int $cid, int $id, string $role): array {
    return row_of('encyclopedia_entries', $cid, $id, 'Entry not found', fn($e) => $role !== 'gm' && (int)$e['is_secret']);
}
/** The entry of campaign $cid named $name (any case), secret or not, or null. */
function entry_by_name(int $cid, string $name): ?array {
    $st = db()->prepare('SELECT id, name, is_secret FROM encyclopedia_entries WHERE campaign_id=? AND name=?');
    $st->execute([$cid, $name]);
    return $st->fetch() ?: null;
}
/** A player may run into the name of a GM-only entry this many times a day in one campaign. "Pick another name" has to
 * be said (two entries can't share a name), and it tells them an entry they can't see has that name, so the tries are
 * few: past them, a player changes no names in the campaign until tomorrow, taken or not, and learns nothing more. */
const SECRET_NAME_TRIES = 5;
/** Call before checking a player's new name against the campaign's entries. */
function secret_name_guard(int $cid): void {
    if (role($cid) === 'gm' || !cfg('rate_limit_enabled', true)) return;
    $st = db()->prepare("SELECT hits FROM rate_limits WHERE bucket='secret_name' AND id=? AND window_start=?");
    $st->execute(["c$cid:u" . me()['id'], (int)(floor(time() / 86400) * 86400)]);
    if ((int)$st->fetchColumn() >= SECRET_NAME_TRIES) fail('You have tried several names that are already taken. You can name and rename things here again tomorrow, or ask your GM', 429, 'rate_limited');
}
/** A player's name is a GM-only entry's: count the try, and say only that the name won't do. */
function secret_name_taken(int $cid, string $code = ''): void {
    rate_limit('secret_name', "c$cid:u" . me()['id'], SECRET_NAME_TRIES + 1, 86400);
    fail('Pick another name', 409, $code);
}
/** The entry of campaign $cid that $name is the name or an alias of (any case), secret or not, or null. */
function entry_named(int $cid, string $name): ?array {
    if ($e = entry_by_name($cid, $name)) return $e;
    return entry_alias_index($cid)[mb_strtolower($name)] ?? null;
}
/** Every alias in campaign $cid, lower-cased => its entry, read once a request: entries_add and the Scabard import ask
 * entry_named() hundreds of times in one request. entry_alias_forget() after a change to anyone's aliases. */
function entry_alias_index(int $cid, bool $forget = false): array {
    static $idx = [];
    if ($forget) { unset($idx[$cid]); return []; }
    if (!isset($idx[$cid])) {
        $idx[$cid] = [];
        $st = db()->prepare("SELECT id, name, is_secret, aliases_json FROM encyclopedia_entries WHERE campaign_id=? AND aliases_json IS NOT NULL");
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $e) foreach (entry_aliases($e) as $a) $idx[$cid][mb_strtolower($a)] ??= $e;
    }
    return $idx[$cid];
}
function entry_alias_forget(int $cid): void { entry_alias_index($cid, true); }

/** Answer one of these actions: api/index.php sends them here, once api/actions.php has let them through. */
function encyclopedia_action(string $action): void {
    switch ($action) {
    case 'encyclopedia':
        $cid = cid();
        $role = role($cid);
        $isGm = $role === 'gm';
        $st = db()->prepare('SELECT e.id, e.name, e.category, e.facts_json, e.aliases_json, e.notes, ' . ($isGm ? 'e.gm_notes, ' : '') . 'e.is_secret, e.version, e.created_by, e.updated_at, ' . AUTHOR_SQL . ' AS author, ' . user_name_sql() . ' AS player
            FROM encyclopedia_entries e LEFT JOIN users u ON u.id=e.created_by LEFT JOIN campaign_members m ON m.campaign_id=e.campaign_id AND m.user_id=e.created_by
            WHERE e.campaign_id=?' . ($isGm ? '' : ' AND e.is_secret=0') . ' ORDER BY e.name');
        $st->execute([$cid]);
        $tokens = token_urls($cid, $isGm)['entry'];
        $fields = campaign_entry_fields($cid);
        $entries = array_map(function ($e) use ($isGm, $tokens, $fields) {
            $e['id'] = (int)$e['id'];
            $e['facts'] = facts_out($e['facts_json'], $e['category'], $fields, $isGm);
            unset($e['facts_json']);
            $e['token_url'] = $tokens[$e['id']] ?? null;
            $e['aliases'] = entry_aliases($e);
            $e['notes'] = rich_for($e['notes'], $isGm);
            unset($e['aliases_json']);
            $e['is_secret'] = (bool)$e['is_secret'];
            $e['version'] = (int)$e['version'];
            $e['created_by'] = $e['created_by'] !== null ? (int)$e['created_by'] : null;
            return $e;
        }, $st->fetchAll());
        attach_tags($entries, 'entry');
        out(['entries' => $entries, 'tags' => entry_tags($cid), 'ignored' => ignored_terms($cid, $role),
            'relations' => relations_list($cid, $isGm), 'relation_types' => relation_types($cid, $isGm),
            'files' => entry_files($cid, $isGm), 'uploads' => upload_info(),
            'characters' => (object)characters_by_entry($cid, $isGm)]);

    case 'encyclopedia_sources':
        // Everything written in the campaign that this member may read, for the detector's full scan and for an
        // entry's "Mentioned in" list. secret: only GMs can read it, so names found only there start as GM only.
        $cid = cid();
        $role = role($cid);
        $isGm = $role === 'gm';
        $out = [];
        $add = function (array $src, $text, bool $secret = false, string $format = 'plain') use (&$out) {
            if (trim((string)$text) === '') return;
            $out[] = $src + ['text' => (string)$text, 'format' => $format, 'secret' => $secret];
        };
        $st = db()->prepare("SELECT abs_day, notes, notes_format, gm_notes, gm_notes_format, locations FROM days WHERE campaign_id=?
            AND (COALESCE(notes, '') <> '' OR COALESCE(gm_notes, '') <> '' OR COALESCE(locations, '') <> '') ORDER BY abs_day");
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $d) {
            $ad = (int)$d['abs_day'];
            $add(['kind' => 'locations', 'abs_day' => $ad], $d['locations']);
            if ($d['notes_format'] === 'html') {
                $add(['kind' => 'day_notes', 'abs_day' => $ad], rich_open($d['notes']), false, 'html');
                if ($isGm) $add(['kind' => 'day_notes', 'abs_day' => $ad], rich_secrets($d['notes']), true, 'html');
            } else $add(['kind' => 'day_notes', 'abs_day' => $ad], $d['notes'], false, $d['notes_format']);
            if ($isGm) $add(['kind' => 'day_gm_notes', 'abs_day' => $ad], $d['gm_notes'], true, $d['gm_notes_format']);
        }
        $st = db()->prepare('SELECT abs_day, shift, activity' . ($isGm ? ', gm_notes' : '') . ' FROM shifts WHERE campaign_id=? ORDER BY abs_day, shift');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $s) {
            $src = ['abs_day' => (int)$s['abs_day'], 'shift' => (int)$s['shift']];
            $add(['kind' => 'activity'] + $src, $s['activity']);
            if ($isGm) $add(['kind' => 'shift_gm_notes'] + $src, $s['gm_notes'], true);
        }
        $st = db()->prepare('SELECT abs_day, shift, body FROM shift_notes WHERE campaign_id=? ORDER BY abs_day, shift, id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $n) $add(['kind' => 'shift_note', 'abs_day' => (int)$n['abs_day'], 'shift' => (int)$n['shift']], $n['body']);
        $st = db()->prepare('SELECT id, abs_day, title, body, body_format, is_secret FROM events WHERE campaign_id=?' . ($isGm ? '' : ' AND is_secret=0') . ' ORDER BY abs_day, id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $e) {
            $src = ['kind' => 'event', 'id' => (int)$e['id'], 'abs_day' => (int)$e['abs_day'], 'title' => $e['title']];
            $add($src, trim($e['title'] . "\n" . day_note_text($e['body'], $e['body_format'])), (bool)$e['is_secret']);
        }
        $st = db()->prepare('SELECT e.id, e.abs_day, e.title, e.is_secret, n.body FROM event_notes n JOIN events e ON e.id=n.event_id
            WHERE e.campaign_id=?' . ($isGm ? '' : ' AND e.is_secret=0') . ' ORDER BY e.abs_day, n.id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $n) $add(['kind' => 'event_note', 'id' => (int)$n['id'], 'abs_day' => (int)$n['abs_day'], 'title' => $n['title']], $n['body'], (bool)$n['is_secret']);
        $uid = me()['id'];
        $spdC = camp_spd(campaign_row($cid));
        $st = db()->prepare('SELECT r.id, r.due_shift, r.title, r.body, r.audience FROM reminders r WHERE r.campaign_id=? AND ' . reminder_visible_sql($isGm) . ' ORDER BY r.due_shift, r.id');
        $st->execute([$cid, $uid]);
        foreach ($st->fetchAll() as $r) {
            $add(['kind' => 'reminder', 'id' => (int)$r['id'], 'abs_day' => floordiv((int)$r['due_shift'], $spdC), 'title' => $r['title']],
                trim($r['title'] . "\n" . $r['body']), $isGm && $r['audience'] !== 'all');
        }
        $st = db()->prepare('SELECT id, kind, title, start_shift, notes' . ($isGm ? ', gm_notes' : '') . ' FROM downtimes WHERE campaign_id=? ORDER BY start_shift, id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $d) {
            $src = ['kind' => 'downtime', 'id' => (int)$d['id'], 'abs_day' => floordiv((int)$d['start_shift'], $spdC), 'title' => $d['title'] ?: ucwords(str_replace('_', ' ', $d['kind']))];
            $add($src, trim($d['title'] . "\n" . $d['notes']));
            if ($isGm) $add(['kind' => 'downtime_gm_notes'] + $src, $d['gm_notes'], true);
        }
        // Party Holdings: short boxes (names, places, items) are read as titles, where an everyday first word isn't a name.
        $st = db()->prepare('SELECT id, name, location, description FROM holdings WHERE campaign_id=? AND character_id IS NULL ORDER BY id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $h) {
            $add(['kind' => 'holding', 'id' => (int)$h['id'], 'title' => $h['name'], 'short' => true], trim($h['name'] . "\n" . $h['location']));
            $add(['kind' => 'holding', 'id' => (int)$h['id'], 'title' => $h['name']], $h['description']);
        }
        $st = db()->prepare('SELECT h.name, s.item FROM holding_storage s JOIN holdings h ON h.id=s.holding_id WHERE h.campaign_id=? AND h.character_id IS NULL ORDER BY s.id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $x) $add(['kind' => 'storage', 'title' => $x['name'], 'short' => true], $x['item']);
        $st = db()->prepare('SELECT item, location FROM party_gear WHERE campaign_id=? AND character_id IS NULL ORDER BY id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $g) $add(['kind' => 'gear', 'short' => true], trim($g['item'] . "\n" . $g['location']));
        $st = db()->prepare('SELECT currency, location FROM party_funds WHERE campaign_id=? AND character_id IS NULL ORDER BY id');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $f) $add(['kind' => 'funds', 'short' => true], trim($f['currency'] . "\n" . $f['location']));
        $st = db()->prepare('SELECT id, title, description, body FROM library_tomes WHERE campaign_id=? ORDER BY title');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $t) {
            $add(['kind' => 'tome', 'id' => (int)$t['id'], 'title' => $t['title'], 'short' => true], trim($t['title'] . "\n" . $t['description']));
            $add(['kind' => 'tome', 'id' => (int)$t['id'], 'title' => $t['title']], rich_open($t['body']), false, 'html');
            if ($isGm) $add(['kind' => 'tome', 'id' => (int)$t['id'], 'title' => $t['title']], rich_secrets($t['body']), true, 'html');
        }
        // a published summary for everyone (its secret paragraphs for GMs only); the rest, and the notes, for GMs
        $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=?' . ($isGm ? '' : ' AND is_published=1') . ' ORDER BY number');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $x) {
            $src = ['kind' => 'session', 'id' => (int)$x['id'], 'title' => $x['title'] !== '' ? $x['title'] : "Session {$x['number']}"];
            foreach (['summary', 'rewards', 'loot'] as $f) {
                if (!array_key_exists($f, $x)) continue;
                $add($src, rich_open($x[$f]), !(int)$x['is_published'], 'html');
                if ($isGm) $add($src, rich_secrets($x[$f]), true, 'html');
            }
        }
        if ($isGm) {   // the notes: a session's text box, or its old rows while it has never been saved as text
            $st = db()->prepare('SELECT id, number, title, notes_text FROM play_sessions WHERE campaign_id=? AND notes_text IS NOT NULL ORDER BY number');
            $st->execute([$cid]);
            foreach ($st->fetchAll() as $x) if (trim((string)$x['notes_text']) !== '')
                $add(['kind' => 'session_note', 'id' => (int)$x['id'], 'title' => $x['title'] !== '' ? $x['title'] : "Session {$x['number']}"], $x['notes_text'], true);
            $st = db()->prepare('SELECT n.text, s.id, s.number, s.title FROM session_notes n JOIN play_sessions s ON s.id=n.session_id WHERE n.campaign_id=? AND s.notes_text IS NULL ORDER BY s.number, n.position');
            $st->execute([$cid]);
            foreach ($st->fetchAll() as $x) $add(['kind' => 'session_note', 'id' => (int)$x['id'], 'title' => $x['title'] !== '' ? $x['title'] : "Session {$x['number']}", 'short' => true], $x['text'], true);
        }
        $st = db()->prepare('SELECT id, name, notes, is_secret' . ($isGm ? ', gm_notes' : '') . ' FROM encyclopedia_entries WHERE campaign_id=?' . ($isGm ? '' : ' AND is_secret=0') . ' ORDER BY name');
        $st->execute([$cid]);
        foreach ($st->fetchAll() as $e) {
            $src = ['kind' => 'entry', 'id' => (int)$e['id'], 'title' => $e['name']];
            $add($src, rich_open($e['notes']), (bool)$e['is_secret'], 'html');
            if ($isGm) $add($src, rich_secrets($e['notes']), true, 'html');
            if ($isGm) $add(['kind' => 'entry_gm_notes'] + $src, $e['gm_notes'], true, 'html');
        }
        // names (JSON list, from an entry's "Mentioned in" and "Where it was found"): only the sources that contain one of
        // them, any case, so an entry's page isn't sent the whole campaign's text; the page still decides what counts
        $names = $_GET['names'] ?? null;
        if (is_string($names) && strlen($names) <= 8000 && is_array($list = json_decode($names, true)) && $list) {
            $flat = fn(string $t): string => (string)preg_replace('/\s+/u', ' ', $t);   // a name may break across lines
            $list = array_values(array_filter(array_map(fn($n) => is_string($n) ? trim($flat($n)) : '', array_slice($list, 0, 40)), fn($n) => $n !== ''));
            $out = array_values(array_filter($out, function ($src) use ($list, $flat) {
                $text = $flat($src['format'] === 'html' ? rich_html_plain($src['text']) : $src['text']);
                foreach ($list as $n) if (mb_stripos($text, $n) !== false) return true;
                return false;
            }));
        }
        out(['sources' => $out]);

    case 'entry_save':
        // A new entry, or a change to one. Players change the name, tags and Public notes of entries that aren't
        // secret; GM notes and whether an entry is secret are only for GMs, and are kept as they were otherwise.
        $cid = cid();
        $role = role($cid);
        $isGm = $role === 'gm';
        $id = p('id') ? int_in(p('id'), 1) : null;
        $old = $id ? entry_row($cid, $id, $role) : null;
        $name = entry_name(p('name'));
        $same = entry_named($cid, $name);
        if (!$old || $name !== $old['name'] || array_key_exists('aliases', body())) secret_name_guard($cid);
        if ($same && (int)$same['id'] !== $id) {
            if (!$isGm && (int)$same['is_secret']) secret_name_taken($cid);
            fail("\"$name\" is already a name of \"{$same['name']}\"", 409);
        }
        $aliases = array_key_exists('aliases', body()) ? aliases_in(p('aliases'), $cid, $name, $id) : ($old['aliases_json'] ?? null);
        $rich = fn(string $k) => array_key_exists($k, body()) ? (rich_html_clean((string)str_in(p($k), 200000)) ?: null) : ($old[$k] ?? null);
        $notes = $rich('notes');
        // a player never had the GM's secret paragraphs to send back, so they are kept from the stored copy
        if (!$isGm && array_key_exists('notes', body())) $notes = rich_keep_secrets($old['notes'] ?? null, (string)$notes) ?: null;
        $gmNotes = $isGm ? $rich('gm_notes') : ($old['gm_notes'] ?? null);
        $secret = $isGm ? (p('is_secret', $old ? (bool)$old['is_secret'] : false) ? 1 : 0) : 0;
        $category = array_key_exists('category', body()) ? category_in(p('category')) : ($old['category'] ?? null);
        if ($old && !$isGm && $name !== $old['name']) {
            // a character's name is its player's to change
            $owner = db()->prepare('SELECT owner_id FROM sheet_characters WHERE entry_id=?');
            $owner->execute([$id]);
            $o = $owner->fetch();
            if ($o && (int)$o['owner_id'] !== me()['id']) fail('Only its player or a GM can rename this character', 403);
        }
        db()->beginTransaction();
        if ($old) {
            history_before($cid, 'entry', $id);
            // version: the copy the editor opened. When someone else has saved since, the save is refused, as for tomes, so
            // it doesn't overwrite their words; a save without one (an older page) isn't checked.
            $stale = p('version') !== null ? ' AND version=' . int_in(p('version'), 1) : '';
            $st = db()->prepare('UPDATE encyclopedia_entries SET name=?, aliases_json=?, notes=?, gm_notes=?, is_secret=?' . entry_bump() . " WHERE id=?$stale");
            $st->execute([$name, $aliases, $notes, $gmNotes, $secret, $id]);
            if ($stale && !$st->rowCount()) {
                db()->rollBack();
                fail('Someone saved this entry after you opened it. Copy what you wrote, reload, and add it again', 409, 'stale');
            }
        } else {
            db()->prepare('INSERT INTO encyclopedia_entries (campaign_id, name, aliases_json, notes, gm_notes, is_secret, created_by) VALUES (?,?,?,?,?,?,?)')
                ->execute([$cid, $name, $aliases, $notes, $gmNotes, $secret, me()['id']]);
            $id = (int)db()->lastInsertId();
        }
        $facts = array_key_exists('facts', body()) ? facts_in(p('facts'), $category, campaign_entry_fields($cid), $isGm, $old['facts_json'] ?? null) : ($old['facts_json'] ?? null);
        db()->prepare('UPDATE encyclopedia_entries SET category=?, facts_json=? WHERE id=?')->execute([$category, $facts, $id]);
        if (array_key_exists('tags', body())) {
            save_event_tags($cid, $id, p('tags'), 'entry');
            character_kind_from_tags($cid, $id, $isGm);   // a PC or NPC tag changed here changes the character's Kind
        }
        if ($old) character_names_sync($id);
        history_record($cid, 'entry', $id);
        $v = db()->prepare('SELECT version FROM encyclopedia_entries WHERE id=?');
        $v?->execute([$id]);
        $version = $v ? (int)$v->fetchColumn() : 1;
        db()->commit();
        out(['ok' => true, 'id' => $id, 'version' => $version]);

    case 'secret_reveal':
        // GM: make a run of GM-only paragraphs public, in an entry's public notes, a tome, or a session's summary, rewards or
        // loot, and (log) note it as an
        // event on the campaign's current day. which: the indexes of those <aside>s in the stored text, with the text the
        // GM's page showed for each, so a note changed since is refused rather than the wrong paragraphs revealed.
        $cid = cid(); need_gm($cid);
        $kind = p('kind');
        $id = int_in(p('id'), 1);
        $field = null;
        if ($kind === 'entry') { $row = entry_row($cid, $id, 'gm'); $html = (string)$row['notes']; $name = $row['name']; }
        elseif ($kind === 'tome') { $row = tome_row($cid, $id); $html = (string)$row['body']; $name = $row['title']; }
        elseif ($kind === 'session') { // a session's summary, rewards or loot (id: the session)
            $field = (string)p('field');
            if (!in_array($field, ['summary', 'rewards', 'loot'], true)) fail('Pick the summary, rewards or loot');
            $row = session_row($cid, $id); $html = (string)$row[$field]; $name = $row['title'] !== '' ? $row['title'] : 'Session ' . $row['number'];
        } else fail('Pick an entry, a tome or a session');
        $which = p('which');
        if (!is_array($which) || !$which || count($which) > 200) fail('Pick the paragraphs to reveal');
        preg_match_all(RICH_SECRET_RE, $html, $m, PREG_OFFSET_CAPTURE);
        $plain = [];
        foreach ($which as $w) {
            $i = is_array($w) ? int_in($w['index'] ?? null) : -1;
            $hit = $m[0][$i] ?? null;
            $flat = fn(string $t) => trim(preg_replace('/\s+/u', ' ', $t) ?? '');
            $text = $hit ? rich_html_plain($hit[0]) : null;
            if ($text === null || $flat($text) !== $flat((string)($w['text'] ?? ''))) fail('This note has changed since you opened it. Reload and try again', 409, 'stale');
            $plain[$i] = $text;
        }
        krsort($plain);  // from the end, so the earlier offsets still hold
        foreach (array_keys($plain) as $i) {
            [$tag, $at] = $m[0][$i];
            $html = substr_replace($html, '<p>' . substr($tag, 7, -8) . '</p>', $at, strlen($tag));
        }
        history_before($cid, $kind, $id);
        if ($kind === 'entry') db()->prepare('UPDATE encyclopedia_entries SET notes=?' . entry_bump() . ' WHERE id=?')->execute([$html, $id]);
        elseif ($kind === 'tome') db()->prepare('UPDATE library_tomes SET body=?, version=version+1, updated_by=? WHERE id=?')->execute([$html, me()['id'], $id]);
        else db()->prepare("UPDATE play_sessions SET $field=?, version=version+1 WHERE campaign_id=? AND id=?")->execute([$html, $cid, $id]);   // $field is one of three names, checked above
        history_record($cid, $kind, $id);
        $event = null;
        if (p('log')) {
            $c = campaign_row($cid);
            $today = floordiv((int)$c['current_shift'], camp_spd($c));
            db()->prepare('INSERT INTO events (abs_day, title, body, is_secret, campaign_id, created_by) VALUES (?,?,?,0,?,?)')
                ->execute([$today, mb_substr("Revealed: $name", 0, 200), implode("\n", array_reverse($plain)), $cid, me()['id']]);
            $event = (int)db()->lastInsertId();
            save_event_tags($cid, $event, [['name' => 'Revealed']]);
        }
        out(['ok' => true, 'event_id' => $event]);

    case 'item_reveal':
        // GM: make a whole GM-only entry, event, map, pin or route public, or a day's Secret notes join its Public notes.
        // For any but an event, (log) also note "Revealed: name" as an event on the
        // campaign's current day, as revealing a paragraph does; an event is its own record, so it has no log line.
        $cid = cid(); need_gm($cid);
        $kind = p('kind');
        $id = int_in(p('id'), 1);
        $event = null;
        if ($kind === 'entry') {
            $row = entry_row($cid, $id, 'gm');
            if (!(int)$row['is_secret']) fail('That entry is already public', 409, 'public');
            db()->beginTransaction();
            history_before($cid, 'entry', $id);
            db()->prepare('UPDATE encyclopedia_entries SET is_secret=0' . entry_bump() . ' WHERE campaign_id=? AND id=?')->execute([$cid, $id]);
            history_record($cid, 'entry', $id);
            if (p('log')) {
                $c = campaign_row($cid);
                $today = floordiv((int)$c['current_shift'], camp_spd($c));
                db()->prepare('INSERT INTO events (abs_day, title, body, is_secret, campaign_id, created_by) VALUES (?,?,?,0,?,?)')
                    ->execute([$today, mb_substr('Revealed: ' . $row['name'], 0, 200), null, $cid, me()['id']]);
                $event = (int)db()->lastInsertId();
                save_event_tags($cid, $event, [['name' => 'Revealed']]);
            }
            db()->commit();
        } elseif ($kind === 'event') {
            $st = db()->prepare('UPDATE events SET is_secret=0 WHERE campaign_id=? AND id=? AND is_secret=1');
            $st->execute([$cid, $id]);
            if (!$st->rowCount()) {
                $ex = db()->prepare('SELECT 1 FROM events WHERE campaign_id=? AND id=?');
                $ex->execute([$cid, $id]);
                if (!$ex->fetchColumn()) fail('Event not found', 404);
                fail('That event is already public', 409, 'public');
            }
        } elseif ($kind === 'day') { // a day's Secret notes join its Public notes (id: the absolute day)
            $st = db()->prepare('SELECT notes, notes_format, gm_notes, gm_notes_format FROM days WHERE campaign_id=? AND abs_day=? FOR UPDATE');
            db()->beginTransaction();
            $st->execute([$cid, $id]);
            $row = $st->fetch() ?: fail('That day has no notes', 404);
            if (trim((string)$row['gm_notes']) === '') fail('That day has no secret notes', 409, 'empty');
            $rich = fn($t, $f) => $f === 'html' ? (string)$t : implode('', array_map(fn($l) => '<p>' . htmlspecialchars($l, ENT_NOQUOTES, 'UTF-8') . '</p>', array_filter(preg_split('/\R/u', (string)$t) ?: [], fn($l) => trim($l) !== '')));
            $merged = rich_html_clean($rich($row['notes'], $row['notes_format']) . $rich($row['gm_notes'], $row['gm_notes_format']));
            history_before($cid, 'day', $id);
            db()->prepare("UPDATE days SET notes=?, notes_format='html', gm_notes=NULL, gm_notes_format='plain', version=version+1 WHERE campaign_id=? AND abs_day=?")->execute([$merged ?: null, $cid, $id]);
            history_record($cid, 'day', $id);
            if (p('log')) {
                db()->prepare('INSERT INTO events (abs_day, title, body, is_secret, campaign_id, created_by) VALUES (?,?,?,0,?,?)')
                    ->execute([$id, 'Revealed: secret notes for day ' . $id, null, $cid, me()['id']]);
                $event = (int)db()->lastInsertId();
                save_event_tags($cid, $event, [['name' => 'Revealed']]);
            }
            db()->commit();
        } elseif (in_array($kind, ['map', 'pin', 'route', 'area'], true)) { // a GM-only map, pin or route shown to the players
            $sql = ['map' => "SELECT m.name, m.name AS map_name, m.is_secret FROM maps m WHERE m.campaign_id=? AND m.id=?",
                'pin' => "SELECT COALESCE(NULLIF(p.label, ''), e.name, v.title, 'a pin') AS name, m.name AS map_name, p.is_secret FROM map_pins p JOIN maps m ON m.id=p.map_id
                    LEFT JOIN encyclopedia_entries e ON e.id=p.entry_id LEFT JOIN events v ON v.id=p.event_id WHERE p.campaign_id=? AND p.id=?",
                'route' => "SELECT r.name, m.name AS map_name, r.is_secret FROM map_routes r JOIN maps m ON m.id=r.map_id WHERE r.campaign_id=? AND r.id=?",
                'area' => "SELECT a.name, m.name AS map_name, a.is_secret FROM map_areas a JOIN maps m ON m.id=a.map_id WHERE a.campaign_id=? AND a.id=?"][$kind];
            $st = db()->prepare($sql);
            $st->execute([$cid, $id]);
            $row = $st->fetch() ?: fail(ucfirst($kind) . ' not found', 404);
            if (!(int)$row['is_secret']) fail("That $kind is already public", 409, 'public');
            db()->beginTransaction();
            $table = ['map' => 'maps', 'pin' => 'map_pins', 'route' => 'map_routes', 'area' => 'map_areas'][$kind];
            db()->prepare("UPDATE `$table` SET is_secret=0 WHERE campaign_id=? AND id=?")->execute([$cid, $id]);
            if (p('log')) {
                $c = campaign_row($cid);
                $today = floordiv((int)$c['current_shift'], camp_spd($c));
                $title = $kind === 'map' ? "Revealed: the map {$row['name']}" : ($kind === 'pin' ? "Revealed: {$row['name']} on {$row['map_name']}" : "Revealed: the $kind {$row['name']} on {$row['map_name']}");
                db()->prepare('INSERT INTO events (abs_day, title, body, is_secret, campaign_id, created_by) VALUES (?,?,?,0,?,?)')
                    ->execute([$today, mb_substr($title, 0, 200), null, $cid, me()['id']]);
                $event = (int)db()->lastInsertId();
                save_event_tags($cid, $event, [['name' => 'Revealed']]);
            }
            db()->commit();
        } else fail('Pick an entry, an event, a day, a map, a pin, a route or an area');
        out(['ok' => true, 'event_id' => $event]);

    case 'entries_add':
        // The detector's approved names: [{name, is_secret, category?, tags: [{name, color?}]}], or {name, alias_of: entry id} to add
        // the name to an entry that exists as another name for it. A name that is already a name of an entry is left as
        // it is. A player who sends the name of a secret entry is told nothing; the word joins the players' turned-down
        // list so they aren't asked about it again.
        $cid = cid();
        $role = role($cid);
        $isGm = $role === 'gm';
        $list = p('entries', []);
        if (!is_array($list) || count($list) > 500) fail('Send up to 500 entries at a time');
        $added = []; $aliased = [];
        $ins = db()->prepare('INSERT INTO encyclopedia_entries (campaign_id, name, is_secret, created_by) VALUES (?,?,?,?)');
        $upd = db()->prepare('UPDATE encyclopedia_entries SET aliases_json=?' . entry_bump() . ' WHERE id=?');
        $cat = db()->prepare('UPDATE encyclopedia_entries SET category=? WHERE id=?');
        $ign = db()->prepare('INSERT IGNORE INTO encyclopedia_ignored (campaign_id, scope, term) VALUES (?,?,?)');
        db()->beginTransaction();
        foreach ($list as $x) {
            if (!is_array($x)) fail('Expected a list of entries');
            $name = entry_name($x['name'] ?? '');
            $same = entry_named($cid, $name);
            if ($same) {
                if (!$isGm && (int)$same['is_secret']) $ign->execute([$cid, 'player', $name]);
                continue;
            }
            if (!empty($x['alias_of'])) {
                $of = entry_row($cid, int_in($x['alias_of'], 1), $role);
                $list = entry_aliases($of);
                $list[] = $name;
                $upd->execute([aliases_in($list, $cid, $of['name'], (int)$of['id']), $of['id']]);
                entry_alias_forget($cid);
                $aliased[] = ['id' => (int)$of['id'], 'name' => $of['name'], 'alias' => $name];
                continue;
            }
            $ins->execute([$cid, $name, $isGm && !empty($x['is_secret']) ? 1 : 0, me()['id']]);
            $id = (int)db()->lastInsertId();
            if (isset($x['tags'])) save_event_tags($cid, $id, $x['tags'], 'entry');
            if (!empty($x['category'])) $cat->execute([category_in($x['category']), $id]);
            $added[] = ['id' => $id, 'name' => $name, 'category' => !empty($x['category']) ? category_in($x['category']) : null];
        }
        db()->commit();
        out(['ok' => true, 'added' => $added, 'aliased' => $aliased]);

    case 'entry_note_add':
        // A line added to the end of an entry's notes, from At the Table: anyone to its Public notes (not on a secret
        // entry), and a GM to its GM notes with gm_only.
        $cid = cid();
        $role = role($cid);
        $e = entry_row($cid, int_in(p('id'), 1), $role);
        $text = trim((string)str_in(p('body'), 5000, false));
        if ($text === '') fail('Note is empty');
        $para = '<p>' . nl2br(htmlspecialchars($text, ENT_QUOTES | ENT_HTML5, 'UTF-8'), false) . '</p>';
        $col = $role === 'gm' && p('gm_only') ? 'gm_notes' : 'notes';
        history_before($cid, 'entry', (int)$e['id']);
        db()->prepare("UPDATE encyclopedia_entries SET $col=?" . entry_bump() . ' WHERE id=?')->execute([rich_html_clean((string)$e[$col] . $para), $e['id']]);
        history_record($cid, 'entry', (int)$e['id']);
        out(['ok' => true, 'id' => (int)$e['id']]);

    case 'entry_delete':
        $cid = cid();
        $role = role($cid);
        $e = entry_row($cid, int_in(p('id'), 1), $role);
        if ($role !== 'gm' && (int)$e['created_by'] !== me()['id']) fail('Only a GM can delete an entry someone else added', 403);
        $st = db()->prepare('SELECT 1 FROM sheet_characters WHERE entry_id=?');
        $st->execute([$e['id']]);
        if ($st->fetchColumn()) fail('Delete its character sheet first', 409, 'has_character');
        db()->beginTransaction();
        attachments_purge($cid, 'encyclopedia', (int)$e['id']);
        history_purge($cid, 'entry', (int)$e['id']);
        db()->prepare('DELETE FROM encyclopedia_entries WHERE id=?')->execute([$e['id']]);
        db()->commit();
        out(['ok' => true]);

    case 'terms_ignore': // the detector stops offering these words to this member's side (the GMs, or the players)
        $cid = cid();
        $role = role($cid);
        $terms = p('terms', []);
        if (!is_array($terms) || count($terms) > 500) fail('Send up to 500 words at a time');
        $ins = db()->prepare('INSERT IGNORE INTO encyclopedia_ignored (campaign_id, scope, term) VALUES (?,?,?)');
        foreach ($terms as $t) $ins->execute([$cid, ignore_scope($role), entry_name($t)]);
        out(['ok' => true]);

    case 'term_restore': // offer a turned-down word again
        $cid = cid();
        $role = role($cid);
        db()->prepare('DELETE FROM encyclopedia_ignored WHERE campaign_id=? AND scope=? AND term=?')->execute([$cid, ignore_scope($role), entry_name(p('term'))]);
        out(['ok' => true]);
    }
}
