<?php
/**
 * Play sessions and their notes.
 * Helpers for the actions in api/index.php's switch, which say who may use them in api/actions.php.
 */
declare(strict_types=1);

// ---------- play sessions ----------
// A session is one game night: the GM's quick notes taken during it (notes_text, one text box, GMs only; older
// sessions' notes are rows in session_notes until the page folds them into it) and the summary written from them
// afterwards, which players read once it is published. A campaign has at most one open session (last_day NULL).
// first_shift and last_shift are the absolute shifts it started and ended on (migration 027); NULL on older sessions,
// which cover their first and last days whole. session_shifts (migration 028) holds the shifts a session takes in
// outside that run: a flashback, or a split party's other half played another night.

/** A session of campaign $cid; a player only gets a published one. $lock: FOR UPDATE, inside a transaction. */
function session_row(int $cid, int $id, bool $isGm = true, bool $lock = false): array {
    $st = db()->prepare('SELECT * FROM play_sessions WHERE id=? AND campaign_id=?' . ($isGm ? '' : ' AND is_published=1') . ($lock ? ' FOR UPDATE' : ''));
    $st->execute([$id, $cid]);
    return $st->fetch() ?: fail('Session not found', 404);
}
/** The campaign's open session, or null. */
function open_session(int $cid): ?array {
    $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=? AND last_day IS NULL ORDER BY number DESC LIMIT 1');
    $st->execute([$cid]);
    return $st->fetch() ?: null;
}
/** The campaign's latest session (the highest number), or null. */
function latest_session(int $cid): ?array {
    $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=? ORDER BY number DESC, id DESC LIMIT 1');
    $st->execute([$cid]);
    return $st->fetch() ?: null;
}
/** The shifts each of these sessions takes in outside its run, ascending: session id => [abs shift, ...]. */
function session_extras(array $ids): array {
    $ids = array_values(array_unique(array_map('intval', $ids)));
    if (!$ids) return [];
    $st = db()->prepare('SELECT session_id, abs_shift FROM session_shifts WHERE session_id IN (' . implode(',', array_fill(0, count($ids), '?')) . ') ORDER BY abs_shift');
    $st->execute($ids);
    $out = [];
    foreach ($st->fetchAll() as $r) $out[(int)$r['session_id']][] = (int)$r['abs_shift'];
    return $out;
}
/** The run a session covers, as absolute shifts [first, last]: an older session (no first_shift) its days whole, and an
 * open one up to the clock ($now). */
function session_span(array $s, int $spd, int $now): array {
    $a = $s['first_shift'] !== null ? (int)$s['first_shift'] : (int)$s['first_day'] * $spd;
    $b = $s['last_shift'] !== null ? (int)$s['last_shift'] : ($s['last_day'] !== null ? ((int)$s['last_day'] + 1) * $spd - 1 : $now);
    return [$a, max($a, $b)];
}
/** A session as the browser gets it: the summary only when $full, without its secret paragraphs for a player.
 * $extra: its shifts outside the run, when already looked up (session_extras). */
function session_out(array $s, bool $full, bool $isGm, ?array $extra = null): array {
    $o = ['id' => (int)$s['id'], 'number' => (int)$s['number'], 'title' => $s['title'], 'played_on' => $s['played_on'],
        'first_day' => (int)$s['first_day'], 'last_day' => $s['last_day'] === null ? null : (int)$s['last_day'],
        'first_shift' => $s['first_shift'] === null ? null : (int)$s['first_shift'],
        'last_shift' => $s['last_shift'] === null ? null : (int)$s['last_shift'],
        'is_published' => (bool)(int)$s['is_published'], 'version' => (int)$s['version'], 'undated' => (bool)(int)($s['undated'] ?? 0),
        'extra_shifts' => $extra ?? (session_extras([(int)$s['id']])[(int)$s['id']] ?? []),
        'flashback' => (bool)(int)($s['flashback'] ?? 0)];
    if ($isGm) $o['cliffhanger'] = $s['cliffhanger'] ?? null;   // the GM's own line, never sent to players
    if ($full) {
        $o['summary'] = (string)rich_for($s['summary'], $isGm);
        if (array_key_exists('rewards', $s)) { // the Session Rewards and Loot Found columns, once install.php has added them
            $o['rewards'] = (string)rich_for($s['rewards'], $isGm);
            $o['loot'] = (string)rich_for($s['loot'], $isGm);
        }
    }
    if ($full && $isGm) $o['notes_text'] = $s['notes_text'] ?? null;   // null: never saved, so the page folds the old rows in
    return $o;
}
function snote_out(array $n): array {
    return ['id' => (int)$n['id'], 'session_id' => (int)$n['session_id'], 'position' => (int)$n['position'], 'depth' => (int)$n['depth'],
        'text' => $n['text'], 'abs_shift' => (int)$n['abs_shift'], 'is_covered' => (bool)(int)$n['is_covered']];
}
function snotes(int $sid): array {
    $st = db()->prepare('SELECT * FROM session_notes WHERE session_id=? ORDER BY position, id');
    $st->execute([$sid]);
    return array_map('snote_out', $st->fetchAll());
}
/** End the open sessions of the campaign (or only session $id) at the current shift: its day, and the shift itself. */
function sessions_end_all(int $cid, ?int $id = null): void {
    $c = campaign_row($cid);
    $now = (int)$c['current_shift'];
    $day = floordiv($now, slots_per_day(dec($c['calendar_json'])));
    $where = $id === null ? 'campaign_id=?' : 'id=?';
    db()->prepare("UPDATE play_sessions SET last_day=GREATEST(first_day, ?), last_shift=IF(first_shift IS NULL, NULL, GREATEST(first_shift, ?))
        WHERE $where AND last_day IS NULL")->execute([$day, $now, $id ?? $cid]);
}
/** A new session, numbered after the campaign's last. Open (any open one ended first), it starts on $firstShift, or on the
 * current shift when that falls on $firstDay and the day's first shift otherwise. Given $lastShift too, it is written up
 * afterwards for shifts already played: it ends there, and an open session stays open. */
function session_create(int $cid, int $firstDay, string $title = '', ?string $playedOn = null, ?int $firstShift = null, ?int $lastShift = null): int {
    if ($lastShift === null) sessions_end_all($cid);
    $st = db()->prepare('SELECT COALESCE(MAX(number), 0) + 1 FROM play_sessions WHERE campaign_id=? FOR UPDATE');
    $st->execute([$cid]);
    $number = (int)$st->fetchColumn();
    $c = campaign_row($cid);
    $now = (int)$c['current_shift'];
    $spd = slots_per_day(dec($c['calendar_json']));
    $first = $firstShift ?? (floordiv($now, $spd) === $firstDay ? $now : $firstDay * $spd);
    $last = $lastShift === null ? null : max($first, $lastShift);
    db()->prepare('INSERT INTO play_sessions (campaign_id, number, title, played_on, first_day, last_day, first_shift, last_shift, created_by) VALUES (?,?,?,?,?,?,?,?,?)')
        ->execute([$cid, $number, $title, $playedOn ?? date('Y-m-d'), floordiv($first, $spd), $last === null ? null : floordiv($last, $spd), $first, $last, me()['id']]);
    return (int)db()->lastInsertId();
}
/** The sessions of campaign $cid that need the next one's start as their end: a dated session left open (or brought in
 * by an import without an end) that is not the latest ends where the next dated session starts. */
function sessions_fill_missing_ends(int $cid): void {
    $c = campaign_row($cid);
    $spd = slots_per_day(dec($c['calendar_json']));
    $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=? AND undated=0 ORDER BY number, id');
    $st->execute([$cid]);
    $rows = $st->fetchAll();
    $start = fn(array $x) => $x['first_shift'] !== null ? (int)$x['first_shift'] : (int)$x['first_day'] * $spd;
    for ($i = 0; $i < count($rows) - 1; $i++) {
        $x = $rows[$i];
        if ($x['last_day'] !== null) continue;
        $end = max($start($x), $start($rows[$i + 1]));
        db()->prepare('UPDATE play_sessions SET last_day=?, last_shift=? WHERE id=?')
            ->execute([max((int)$x['first_day'], floordiv($end, $spd)), $x['first_shift'] === null ? null : $end, $x['id']]);
    }
}
/** The latest session of campaign $cid before session number $number (or the latest of all when null) that is not a
 * flashback and has in-game dates: the one a new session carries on from. $isGm false: published ones only. */
function session_carried_from(int $cid, ?int $number = null, bool $isGm = true): ?array {
    $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=? AND flashback=0 AND undated=0' . ($number === null ? '' : ' AND number < ?')
        . ($isGm ? '' : ' AND is_published=1') . ' ORDER BY number DESC LIMIT 1');
    $st->execute($number === null ? [$cid] : [$cid, $number]);
    return $st->fetch() ?: null;
}
/** The loose ends a session's notes leave: each line marked ? with the lines indented under it, as text for the next
 * session's notes. Sessions from before the text box keep them as rows, the ones not ticked as covered. */
function session_loose_ends(array $s): array {
    $out = [];
    if (($s['notes_text'] ?? null) === null) {
        $st = db()->prepare('SELECT depth, text FROM session_notes WHERE session_id=? AND is_covered=0 ORDER BY position, id');
        $st->execute([$s['id']]);
        $in = null;
        foreach ($st->fetchAll() as $n) {
            $t = trim((string)$n['text']); $d = (int)$n['depth'];
            if ($in !== null && $d > $in) { $out[] = str_repeat('    ', $d - $in) . $t; continue; }
            $in = null;
            if (str_starts_with($t, '?')) { $out[] = $t; $in = $d; }
        }
        return $out;
    }
    $in = null;
    foreach (preg_split('/\r?\n/', (string)$s['notes_text']) as $raw) {
        if (trim($raw) === '') continue;
        $w = strlen(str_replace("\t", '    ', $raw)) - strlen(ltrim(str_replace("\t", '    ', $raw)));
        if ($in !== null && $w > $in) { $out[] = substr(str_replace("\t", '    ', $raw), $in); continue; }
        $in = null;
        if (str_starts_with(ltrim($raw), '?')) { $out[] = trim($raw); $in = $w; }
    }
    return $out;
}
/** A session's first and last shifts after its days were changed to $first and $last: a shift that no longer falls on
 * its day becomes that day's first (or last) shift; a session from before 027 keeps none. */
function session_shifts_for_days(array $s, int $cid, int $first, ?int $last): array {
    if ($s['first_shift'] === null) return [null, null];
    $spd = slots_per_day(dec(campaign_row($cid)['calendar_json']));
    $a = (int)$s['first_shift'];
    if (floordiv($a, $spd) !== $first) $a = $first * $spd;
    if ($last === null) return [$a, null];
    $b = $s['last_shift'] === null ? ($last + 1) * $spd - 1 : (int)$s['last_shift'];
    if (floordiv($b, $spd) !== $last) $b = ($last + 1) * $spd - 1;
    return [$a, max($a, $b)];
}
/** The sessions that cover some of day $ad of campaign row $c (a player: the published ones), for the day's shift chips:
 * [id, number, title, slots: the day's shifts it covers]. */
function day_sessions(int $cid, array $c, int $ad, bool $isGm): array {
    $spd = camp_spd($c);
    $lo = $ad * $spd; $hi = $lo + $spd - 1;
    $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=? AND first_day <= ? AND (last_day IS NULL OR last_day >= ?)' . ($isGm ? '' : ' AND is_published=1')
        . ' UNION SELECT s.* FROM play_sessions s JOIN session_shifts x ON x.session_id=s.id WHERE s.campaign_id=? AND x.abs_shift BETWEEN ? AND ?' . ($isGm ? '' : ' AND s.is_published=1')
        . ' ORDER BY number');
    $st->execute([$cid, $ad, $ad, $cid, $lo, $hi]);
    $rows = $st->fetchAll();
    $extras = session_extras(array_column($rows, 'id'));
    $out = [];
    foreach ($rows as $s) {
        [$a, $b] = session_span($s, $spd, (int)$c['current_shift']);
        $slots = [];
        if (!(int)($s['undated'] ?? 0)) for ($x = max($a, $lo); $x <= min($b, $hi); $x++) $slots[] = $x - $lo;   // undated: its extra shifts alone
        foreach ($extras[(int)$s['id']] ?? [] as $x) if ($x >= $lo && $x <= $hi) $slots[] = $x - $lo;
        if (!$slots) continue;
        sort($slots);
        $out[] = ['id' => (int)$s['id'], 'number' => (int)$s['number'], 'title' => $s['title'], 'slots' => array_values(array_unique($slots))];
    }
    return $out;
}
/** A real-world date as YYYY-MM-DD, or null. */
function date_in($v): ?string {
    if ($v === null || $v === '') return null;
    if (!is_string($v) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) || !checkdate((int)substr($v, 5, 2), (int)substr($v, 8, 2), (int)substr($v, 0, 4))) fail('Pick a date');
    return $v;
}

/** Answer one of these actions: api/index.php sends them here, once api/actions.php has let them through. */
function sessions_action(string $action): void {
    switch ($action) {
    case 'sessions': // newest first; a player gets the published ones only
        $cid = cid();
        $isGm = role($cid) === 'gm';
        $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=?' . ($isGm ? '' : ' AND is_published=1') . ' ORDER BY number DESC');
        $st->execute([$cid]);
        $rows = $st->fetchAll();
        $extras = session_extras(array_column($rows, 'id'));
        out(['sessions' => array_map(fn($x) => session_out($x, false, $isGm, $extras[(int)$x['id']] ?? []), $rows)]);

    case 'session': // one session with its summary and pictures; GMs get its notes too
        $cid = cid();
        $isGm = role($cid) === 'gm';
        $s = session_row($cid, int_in($_GET['id'] ?? null, 1), $isGm);
        $files = [];
        $st = db()->prepare("SELECT * FROM attachments WHERE campaign_id=? AND parent_type='session' AND parent_id=?" . ($isGm ? '' : ' AND is_secret=0') . ' ORDER BY id');
        $st->execute([$cid, (int)$s['id']]);
        $files = array_map('attachment_out', $st->fetchAll());
        // the rolls made during it (api/dice.php): those on its shifts that this member may see
        $c = campaign_row($cid);
        // (an undated session covers only the shifts it was added to one at a time)
        $span = (int)($s['undated'] ?? 0) ? [1, 0] : session_span($s, slots_per_day(dec($c['calendar_json'])), (int)$c['current_shift']);
        $rolls = dice_in_shifts($cid, $isGm, $span, session_extras([(int)$s['id']])[(int)$s['id']] ?? []);
        // GMs get the old note rows too while the notes haven't been saved as text, for the page to fold in
        // Previously: the session this one carries on from, with its cliffhanger for a GM (a flashback has none)
        $prev = array_key_exists('flashback', $s) && !(int)$s['flashback'] ? session_carried_from($cid, (int)$s['number'], $isGm) : null;
        $previously = $prev ? ['id' => (int)$prev['id'], 'number' => (int)$prev['number'], 'title' => $prev['title'],
            'summary' => (string)rich_for($prev['summary'], $isGm)] + ($isGm ? ['cliffhanger' => $prev['cliffhanger']] : []) : null;
        out(['session' => session_out($s, true, $isGm) + ['files' => $files, 'rolls' => $rolls, 'previously' => $previously], 'uploads' => upload_info()]
            + ($isGm ? ['notes' => ($s['notes_text'] ?? null) === null ? snotes((int)$s['id']) : []] : []));

    case 'session_save': // GMs: a new session, or a change to one's title, dates or publishing; reopen makes it the open one
        $cid = cid();
        need_gm($cid);
        db()->beginTransaction();
        if (p('id')) {
            $s = session_row($cid, int_in(p('id'), 1), true, true);
            $title = array_key_exists('title', body()) ? trim(preg_replace('/\s+/u', ' ', (string)str_in(p('title'), 200))) : $s['title'];
            $played = array_key_exists('played_on', body()) ? date_in(p('played_on')) : $s['played_on'];
            $first = array_key_exists('first_day', body()) ? int_in(p('first_day')) : (int)$s['first_day'];
            $last = array_key_exists('last_day', body()) ? (p('last_day') === null ? null : int_in(p('last_day'))) : ($s['last_day'] === null ? null : (int)$s['last_day']);
            if (p('reopen')) { sessions_end_all($cid); $last = null; }
            if ($last !== null && $last < $first) fail('The last day can\'t be before the first');
            $pub = array_key_exists('is_published', body()) ? (p('is_published') ? 1 : 0) : (int)$s['is_published'];
            // in-game dates set by hand (or reopening it) date it again; undated: true takes them away
            $undated = array_key_exists('undated', body()) ? (p('undated') ? 1 : 0)
                : (array_key_exists('first_day', body()) || array_key_exists('last_day', body()) || p('reopen') ? 0 : (int)($s['undated'] ?? 0));
            db()->prepare('UPDATE play_sessions SET title=?, played_on=?, first_day=?, last_day=?, is_published=?, undated=? WHERE id=?')
                ->execute([$title, $played, $first, $last, $pub, $undated, $s['id']]);
            if (array_key_exists('cliffhanger', body())) {   // what was left hanging; blank: it ended cleanly
                if (!array_key_exists('cliffhanger', $s)) fail('Open install.php on the server and press Install or upgrade first', 400);
                $hang = trim(preg_replace('/\s+/u', ' ', (string)str_in(p('cliffhanger'), 500)));
                db()->prepare('UPDATE play_sessions SET cliffhanger=? WHERE id=?')->execute([$hang === '' ? null : $hang, $s['id']]);
            }
            [$fs, $ls] = session_shifts_for_days($s, $cid, $first, $last);
            // its in-game start and end set to the shift (the session page's In-game dates…): last_shift null leaves it open,
            // ending any other open session, as Reopen does
            if (array_key_exists('first_shift', body())) {
                $spd = slots_per_day(dec(campaign_row($cid)['calendar_json']));
                $fs = int_in(p('first_shift'));
                $ls = p('last_shift') === null ? null : int_in(p('last_shift'));
                if ($ls !== null && $ls < $fs) fail('It can\'t end before it starts');
                if ($ls === null && $s['last_day'] !== null) {
                    // another open session ends: an earlier one where this one starts (as when dating imported sessions
                    // one after another), a later one on the clock
                    $st = db()->prepare('SELECT * FROM play_sessions WHERE campaign_id=? AND last_day IS NULL AND id<>?');
                    $st->execute([$cid, $s['id']]);
                    foreach ($st->fetchAll() as $o) {
                        if ((int)$o['number'] > (int)$s['number']) { sessions_end_all($cid, (int)$o['id']); continue; }
                        $end = max(session_span($o, $spd, $fs)[0], $fs);
                        db()->prepare('UPDATE play_sessions SET last_day=?, last_shift=? WHERE id=?')
                            ->execute([max((int)$o['first_day'], floordiv($end, $spd)), $o['first_shift'] === null ? null : $end, $o['id']]);
                    }
                }
                $first = floordiv($fs, $spd); $last = $ls === null ? null : floordiv($ls, $spd);
                $undated = array_key_exists('undated', body()) && p('undated') ? 1 : 0;
                db()->prepare('UPDATE play_sessions SET first_day=?, last_day=?, undated=? WHERE id=?')->execute([$first, $last, $undated, $s['id']]);
            }
            db()->prepare('UPDATE play_sessions SET first_shift=?, last_shift=? WHERE id=?')->execute([$fs, $ls, $s['id']]);
            $id = (int)$s['id'];
        } else {
            db()->prepare('SELECT id FROM campaigns WHERE id=? FOR UPDATE')->execute([$cid]); campaign_forget(); // one new session at a time
            $c = campaign_row($cid);
            $spd = slots_per_day(dec($c['calendar_json']));
            // first_shift: started at a shift picked (+ New session's Starting when?, or A new session on a shift); with
            // last_shift too, written up afterwards for shifts already played
            $fs = p('first_shift') === null ? null : int_in(p('first_shift'));
            $ls = $fs === null || p('last_shift') === null ? null : int_in(p('last_shift'));
            $first = $fs !== null ? floordiv($fs, $spd) : (array_key_exists('first_day', body()) ? int_in(p('first_day')) : floordiv((int)$c['current_shift'], $spd));
            $id = session_create($cid, $first, trim((string)str_in(p('title'), 200)), date_in(p('played_on')), $fs, $ls);
        }
        db()->commit();
        out(['ok' => true, 'session' => session_out(session_row($cid, $id), true, true)]);

    case 'session_summary_save': // GMs: the summary, from the copy the page opened (version)
        $cid = cid();
        need_gm($cid);
        $s = session_row($cid, int_in(p('id'), 1));
        $html = rich_html_clean((string)str_in(p('summary'), 2_000_000)) ?: null;
        $set = 'summary=?'; $args = [$html];
        foreach (['rewards', 'loot'] as $f) if (array_key_exists($f, body())) {
            if (!array_key_exists($f, $s)) fail('Open install.php on the server and press Install or upgrade first', 400);
            $set .= ", $f=?";
            $args[] = rich_html_clean((string)str_in(p($f), 2_000_000)) ?: null;
        }
        history_before($cid, 'session', (int)$s['id']);
        $st = db()->prepare("UPDATE play_sessions SET $set, summary_format='html', version=version+1 WHERE id=? AND version=?");
        $st->execute([...$args, $s['id'], int_in(p('version'), 1)]);
        if (!$st->rowCount()) fail('This summary was saved somewhere else after you opened it. Copy what you wrote, reload, and add it again', 409, 'stale');
        history_record($cid, 'session', (int)$s['id']);
        out(['ok' => true, 'session' => session_out(session_row($cid, (int)$s['id']), true, true)]);

    case 'session_notes_save': // GMs: the notes box's text, saved as it is typed. base is the text this copy last had from the
        // server (null for a session never saved as text); when the notes have changed since, nothing is saved (stale)
        $cid = cid();
        need_gm($cid);
        $s = session_row($cid, int_in(p('id'), 1));
        $text = (string)str_in(p('notes_text'), 500_000, false);
        $base = p('base') === null ? null : (string)str_in(p('base'), 500_000, false);
        history_before($cid, 'session', (int)$s['id']);
        $st = db()->prepare('UPDATE play_sessions SET notes_text=? WHERE id=? AND notes_text <=> ?');
        $st->execute([$text, $s['id'], $base]);
        if (!$st->rowCount()) {                       // no row changed: already this text, or changed elsewhere
            $now = session_row($cid, (int)$s['id'])['notes_text'];
            if ($now !== $text) fail('These notes were changed in another tab or on another device after this page loaded', 409, 'stale');
        }
        history_record($cid, 'session', (int)$s['id']);
        out(['ok' => true, 'notes_text' => $text]);

    case 'session_end': // GMs: the open session (or the one named) ends on the current shift
        $cid = cid();
        need_gm($cid);
        $st = db()->prepare('SELECT number, title FROM play_sessions WHERE campaign_id=? AND last_day IS NULL' . (p('id') ? ' AND id=?' : ''));
        $st->execute(p('id') ? [$cid, int_in(p('id'), 1)] : [$cid]);
        $ending = $st->fetchAll();
        if (p('id')) sessions_end_all($cid, (int)session_row($cid, int_in(p('id'), 1))['id']);
        else sessions_end_all($cid);
        foreach ($ending as $e) webhook_say($cid, 'session', 'Session ' . (int)$e['number'] . (trim((string)$e['title']) !== '' ? ': ' . webhook_plain((string)$e['title'], 150) : '') . ' has ended.');
        out(['ok' => true]);

    case 'session_next': // GMs: the session after session `from`, which must be the latest. An open `from` ends first, on
        // prev_end (the clock when not given). The new one starts on first_shift and stays open; flashback: true pins it to
        // that one shift before the clock instead, ended as it starts, and the clock never moves for it. cliffhanger sets
        // what was left hanging on the session it carries on from (the latest that is not a flashback); carry: true starts
        // the new notes with that line and the loose ends (? lines) of the sessions it follows. When a later session than
        // `from` already exists (pressed twice, or by another GM), that one comes back with existing: true.
        $cid = cid();
        need_gm($cid);
        db()->beginTransaction();
        db()->prepare('SELECT id FROM campaigns WHERE id=? FOR UPDATE')->execute([$cid]); campaign_forget();   // one new session at a time
        $prev = session_row($cid, int_in(p('from'), 1), true, true);
        if (!array_key_exists('flashback', $prev)) fail('Open install.php on the server and press Install or upgrade first', 400);
        $latest = latest_session($cid);
        if ((int)$latest['id'] !== (int)$prev['id']) {
            db()->commit();
            out(['ok' => true, 'existing' => true, 'session' => session_out($latest, true, true)]);
        }
        $c = campaign_row($cid);
        $spd = slots_per_day(dec($c['calendar_json']));
        $now = (int)$c['current_shift'];
        $flash = (bool)p('flashback');
        $fs = int_in(p('first_shift'));
        if ($flash && $fs >= $now) fail('A flashback goes back before the campaign\'s clock: pick an earlier shift');
        // the session before ends, if it is still open
        if ($prev['last_day'] === null) {
            [$a] = session_span($prev, $spd, $now);
            $end = (int)$prev['flashback'] ? $a : (p('prev_end') === null ? $now : int_in(p('prev_end')));
            if ($end < $a) fail('Session ' . (int)$prev['number'] . ' can\'t end before it started');
            db()->prepare('UPDATE play_sessions SET last_day=?, last_shift=? WHERE id=?')
                ->execute([floordiv($end, $spd), $prev['first_shift'] === null ? null : $end, $prev['id']]);
            webhook_say($cid, 'session', 'Session ' . (int)$prev['number'] . (trim((string)$prev['title']) !== '' ? ': ' . webhook_plain((string)$prev['title'], 150) : '') . ' has ended.');
        }
        sessions_fill_missing_ends($cid);
        // what was left hanging goes on the session the new one carries on from
        $from = session_carried_from($cid);
        if ($from && array_key_exists('cliffhanger', body())) {
            $hang = trim(preg_replace('/\s+/u', ' ', (string)str_in(p('cliffhanger'), 500)));
            db()->prepare('UPDATE play_sessions SET cliffhanger=? WHERE id=?')->execute([$hang === '' ? null : $hang, $from['id']]);
            $from['cliffhanger'] = $hang === '' ? null : $hang;
        }
        // the new notes: where it picks up, then the loose ends still open (a flashback's own, then the session before it)
        $notes = null;
        if (p('carry') && !$flash) {
            $lines = [];
            if ($from && ($from['cliffhanger'] ?? null) !== null) $lines[] = '! Picking up from Session ' . (int)$from['number'] . ': ' . $from['cliffhanger'];
            $seen = [];
            foreach (array_filter([session_row($cid, (int)$prev['id']), $from && (int)$from['id'] !== (int)$prev['id'] ? $from : null]) as $x)
                foreach (session_loose_ends($x) as $l) if (!isset($seen[$l])) { $seen[$l] = true; $lines[] = $l; }
            if ($lines) $notes = implode("\n", $lines) . "\n";
        }
        $st = db()->prepare('SELECT COALESCE(MAX(number), 0) + 1 FROM play_sessions WHERE campaign_id=?');
        $st->execute([$cid]);
        $number = (int)$st->fetchColumn();
        $title = trim(preg_replace('/\s+/u', ' ', (string)str_in(p('title'), 200)));
        db()->prepare('INSERT INTO play_sessions (campaign_id, number, title, played_on, first_day, last_day, first_shift, last_shift, flashback, notes_text, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
            ->execute([$cid, $number, $title, date_in(p('played_on')) ?? date('Y-m-d'), floordiv($fs, $spd), $flash ? floordiv($fs, $spd) : null,
                $fs, $flash ? $fs : null, $flash ? 1 : 0, $notes, me()['id']]);
        $id = (int)db()->lastInsertId();
        db()->commit();
        webhook_say($cid, 'session', 'Session ' . $number . ($title !== '' ? ': ' . webhook_plain($title, 150) : '') . ($flash ? ', a flashback,' : '') . ' has started.');
        out(['ok' => true, 'session' => session_out(session_row($cid, $id), true, true)]);

    case 'session_shift_add': // GMs: a shift for the session to take in; one inside its run is already covered
        $cid = cid();
        need_gm($cid);
        $s = session_row($cid, int_in(p('id'), 1));
        $a = int_in(p('abs_shift'));
        $c = campaign_row($cid);
        [$from, $to] = session_span($s, slots_per_day(dec($c['calendar_json'])), (int)$c['current_shift']);
        if ((int)($s['undated'] ?? 0) || $a < $from || $a > $to) {
            $st = db()->prepare('SELECT COUNT(*) FROM session_shifts WHERE session_id=?');
            $st->execute([$s['id']]);
            if ((int)$st->fetchColumn() >= 500) fail('A session can take in at most 500 shifts outside its run');
            db()->prepare('INSERT IGNORE INTO session_shifts (session_id, abs_shift) VALUES (?,?)')->execute([$s['id'], $a]);
        }
        out(['ok' => true, 'session' => session_out(session_row($cid, (int)$s['id']), false, true)]);

    case 'session_shift_remove': // GMs: a shift taken back out of the session: one it takes in outside its run, or the first or
        // last shift of its run, which then starts a shift later or ends a shift earlier (a run of one shift leaves it undated)
        $cid = cid();
        need_gm($cid);
        db()->beginTransaction();
        $s = session_row($cid, int_in(p('id'), 1), true, true);
        $a = int_in(p('abs_shift'));
        $st = db()->prepare('DELETE FROM session_shifts WHERE session_id=? AND abs_shift=?');
        $st->execute([$s['id'], $a]);
        $c = campaign_row($cid);
        $spd = slots_per_day(dec($c['calendar_json']));
        [$from, $to] = session_span($s, $spd, (int)$c['current_shift']);
        $ended = $s['last_day'] !== null;
        if (!$st->rowCount() && !(int)($s['undated'] ?? 0) && $a >= $from && $a <= $to) {
            $name = 'Session ' . $s['number'];
            if ($from === $to && !$ended) fail("That is the only shift of $name, which is still open: end it or delete it instead");
            if ($from === $to) {
                db()->prepare('UPDATE play_sessions SET undated=1 WHERE id=?')->execute([$s['id']]);
            } else {
                if ($a === $from) $from++;
                elseif ($a === $to && $ended) $to--;
                else fail("That shift is in the middle of $name's run: change where it starts or ends on its page (In-game dates…) instead");
                db()->prepare('UPDATE play_sessions SET first_day=?, first_shift=?, last_day=?, last_shift=? WHERE id=?')
                    ->execute([floordiv($from, $spd), $from, $ended ? floordiv($to, $spd) : null, $ended ? $to : null, $s['id']]);
            }
        }
        db()->commit();
        out(['ok' => true, 'session' => session_out(session_row($cid, (int)$s['id']), false, true)]);

    case 'session_delete': // GMs: the session and its notes
        $cid = cid();
        need_gm($cid);
        $s = session_row($cid, int_in(p('id'), 1));
        history_purge($cid, 'session', (int)$s['id']);
        db()->prepare('DELETE FROM play_sessions WHERE id=?')->execute([$s['id']]);
        attachments_purge($cid, 'session', (int)$s['id']);   // files have no foreign key to cascade
        out(['ok' => true]);
    }
}
