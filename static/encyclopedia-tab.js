/* encyclopedia-tab.js — The Encyclopedia tab: the entry list and pages, linking names in notes to entries, the Feature Highlighter's
 * offers, and the Encyclopedia for virtual tabletops.
 *
 * Moved out of app.js as it was: app.js calls make() once with its shared helpers and state (tabCtx), and gets back
 * what the rest of the app uses. Plain script, no build step. */
(function (root) {
  'use strict';
  function make(ctx) {
    const { DOWNTIME_KINDS, E, trail, itemStar, starsOf, pinButton, ENC_CATEGORIES, entryFields, S, api, attachmentsCard, btn, busy, byline, cal, campaignHeader, clean, confirmDialog, connIndex, connectionsCard, el, encCat, encCatNamed, entryForm, hideTip, isGM, listPage, lockBox, mapLinks, mount, multiPick, post, readerEmpty, relationKinds, route, secretTag, select, shiftNames, tagChip, tagsOf, tip, toast, vs, promptDialog, loadCampaign } = ctx;

    const assistantButton = (...a) => (ctx.assistantButton ? ctx.assistantButton(...a) : null);   // static/assistant-panel.js

    // ------------------------------------------------------------ encyclopedia
    // The Encyclopedia tab keeps the people, places, items and the like that turn up in play. Each save of a note,
    // event, reminder or Locations visited list runs the Feature Highlighter (static/encyclopedia.js) over what was
    // saved and offers the new names it finds; whoever saved says Add, Ignore (never offer it again) or Skip (ask next
    // time). Names of entries are linked wherever they are written, as the text is shown: the stored text never changes.
    let encLinkMemo = null;
    /** The linker for the entries this member can see, rebuilt when the list changes. */
    function encLinker() {
      if (encLinkMemo?.list !== S.encyclopedia) {
        encLinkMemo = { list: S.encyclopedia, linker: Nouns.linker(S.encyclopedia, (e, text) => el('a', { class: 'enc-link' + (e.is_secret ? ' secret' : ''),
          href: `#/c/${S.camp.id}/encyclopedia/${e.id}`, 'data-tip': `📖 ${e.name}${e.is_secret ? ' (GM only)' : ''}${e.preview ? `: ${e.preview}` : '. Nothing written about it yet'}`,
          'data-tip-img': e.pic || null }, text)) };
      }
      return encLinkMemo.linker;
    }
    /** Text with every Encyclopedia name in it linked to its entry. */
    const linked = t => encLinker().text(t);
    /** A stored note as RichText.view() shows it, with the Encyclopedia's names linked. */
    function linkedNote(text, format, cls) {
      const node = RichText.view(text, format, cls);
      if (format === 'html') encLinker().tree(node); else node.replaceChildren(...linked(text));
      return node;
    }
    /** GMs: a 🔓 Reveal button on each run of GM-only paragraphs in a shown entry, tome, session field or day's notes (kind
     * 'entry', 'tome', 'session' with extra { field }, or 'day' with the absolute day as id), which makes them public and
     * can note it as an event on the current day. */
    function revealButtons(node, kind, id, extra = {}) {
      if (!isGM()) return node;
      const all = [...node.querySelectorAll('aside')];
      all.forEach((a, i) => {
        if (a.previousElementSibling?.nodeName === 'ASIDE') return;  // the button goes on the first of a run
        const run = [];
        for (let x = a, j = i; x && x.nodeName === 'ASIDE' && all[j] === x; x = x.nextElementSibling, j++) run.push({ index: j, text: x.textContent.trim() });
        a.prepend(btn('🔓 Reveal', async () => {
          const v = await KIT.dialog({ title: 'Reveal to the players?', message: run.length > 1 ? `These ${run.length} paragraphs become public now.` : 'This paragraph becomes public now.',
            buttons: [{ value: 'log', label: 'Reveal and log it today', cls: 'primary', focus: true }, { value: 'quiet', label: 'Just reveal' }, { value: 'cancel', label: 'Cancel' }] });
          if (v !== 'log' && v !== 'quiet') return;
          try {
            await post('secret_reveal', { kind, id, ...extra, which: run, log: v === 'log' }, S.camp.id);
            toast(v === 'log' ? 'Revealed, and logged on today\'s events' : 'Revealed to the players');
            route();
          } catch (err) { toast(err.message, true); }
        }, 'small rt-reveal', 'Make this GM-only text public: players see it from now on'));
      });
      return node;
    }
    /** For text still open in an editor, where links can't go: a line of links to the entries it mentions. */
    function mentionRow(...texts) {
      const seen = new Set(), list = [];
      for (const [t, format] of texts.map(x => (Array.isArray(x) ? x : [x, 'plain']))) {
        for (const e of encLinker().mentions(Nouns.plain(t, format))) if (!seen.has(e.id)) { seen.add(e.id); list.push(e); }
      }
      if (!list.length) return null;
      return el('div', { class: 'enc-mentions small' }, el('span', { class: 'muted', 'data-tip': 'Encyclopedia entries named in this text. Open one to read or add to it' }, '📖 '),
        list.map(e => el('a', { class: 'enc-link' + (e.is_secret ? ' secret' : ''), href: `#/c/${S.camp.id}/encyclopedia/${e.id}` }, e.name)));
    }
    /** The quests some text touches: by naming the quest, or by naming an entry connected to it (S.questLinks). A line
     * of links, the ones reached through a connection in a lighter hand with what led there; null when there are none. */
    function questRow(...texts) {
      const quests = S.encyclopedia.filter(e => e.category === 'quest');
      if (!quests.length) return null;
      const named = new Map();
      for (const [t, format] of texts.map(x => (Array.isArray(x) ? x : [x, 'plain'])))
        for (const e of encLinker().mentions(Nouns.plain(t || '', format))) named.set(e.id, e);
      const rows = [];
      for (const q of quests) {
        const via = (S.questLinks?.[q.id] || []).filter(id => named.has(id)).map(id => named.get(id));
        if (named.has(q.id) || via.length) rows.push({ q, direct: named.has(q.id), via });
      }
      if (!rows.length) return null;
      rows.sort((a, b) => b.direct - a.direct || a.q.name.localeCompare(b.q.name));
      return el('div', { class: 'enc-quests small' },
        el('span', { class: 'muted', 'data-tip': 'Quests this touches: the ones it names, then the ones it reaches through an entry connected to them' }, '🧭 Quests '),
        rows.map(({ q, direct, via }) => el('span', { class: 'enc-quest' + (direct ? '' : ' implied'), 'data-id': q.id },
          el('a', { class: 'enc-link' + (q.is_secret ? ' secret' : ''), href: `#/c/${S.camp.id}/encyclopedia/${q.id}` }, q.name),
          direct ? null : el('span', { class: 'muted' }, ` via ${via.slice(0, 3).map(x => x.name).join(', ')}${via.length > 3 ? '…' : ''}`))));
    }
    /** Words the campaign already has names for, which the detector never offers: the calendar's months, weekdays, shifts,
     * moons, seasons and eras, the members' names and character names, the names of the event and Encyclopedia tags, and the
     * Long Rest, Short Rest and Downtime labels a rest writes into the shifts. */
    function knownWords() {
      const c = cal();
      const people = S.members.flatMap(m => [m.character_name, m.display_name]).filter(Boolean);
      return [...(c.months || []).map(m => m.name), ...(c.weekdays || []), ...shiftNames(), ...(c.moons || []).map(m => m.name),
        ...(c.seasons || []).map(s => s.name), ...(c.eras || []).flatMap(e => [e?.name, e?.abbr]),
        ...people, ...people.flatMap(n => n.split(/\s+/)), ...S.tags.map(t => t.name), ...S.encTags.map(t => t.name),
        ...Object.values(DOWNTIME_KINDS).map(k => k.label), ...E.SHIFT_ACTIONS.map(a => a.name)].filter(Boolean);
    }
    /** Names the campaign knows the kind of: its regions are Locations and its holidays Events. */
    function knownKinds() {
      const h = {};
      for (const r of S.regions) h[r.name] = 'Location';
      for (const x of S.holidays) h[x.name] = 'Event';
      return h;
    }
    /** The @ list in rich text editors: the Encyclopedia names this member can see, and a new entry made on the spot. */
    function encMentions() {
      return {
        list: () => S.encyclopedia,
        create: async name => {
          try {
            const { id } = await post('entry_save', { name }, S.camp.id);
            S.encyclopedia = [...S.encyclopedia, { id, name, aliases: [], is_secret: false, blank: true, preview: '' }].sort((a, b) => a.name.localeCompare(b.name));
            toast(`${name} added to the Encyclopedia`);
            return true;
          } catch (err) { toast(err.message, true); return false; }
        },
      };
    }
    const detectorOpts = () => ({ known: S.encyclopedia.flatMap(Nouns.namesOf), ignored: [...S.encIgnored, ...encSkipped], stop: knownWords(), hints: knownKinds() });
    // Names skipped in the dialog (or left with Not now) aren't offered again until the page is reloaded; Scan campaign still lists them.
    const encSkipped = new Set();
    /** Run the detector over what was just saved and offer what it finds. sources: see Nouns.find(). */
    async function offerNouns(sources) {
      // a rich text note's GM-only paragraphs are read as secret, so names found only there start as GM only
      sources = sources.flatMap(s => {
        if (s.format !== 'html') return [s];
        const { open, secret } = RichText.split(s.text);
        return [{ ...s, text: open }, { ...s, text: secret, secret: true }];
      });
      const found = Nouns.find(sources.filter(s => s.text && String(s.text).trim()), detectorOpts());
      if (found.length) await nounDialog(found.slice(0, 40));
    }
    /** Ask about each name found: Add it to the Encyclopedia (with a tag, and as GM only for a GM), Ignore it from now on,
     * or Skip it this time. scan: the full check of the campaign (or of one entry or tome, named by where), where every
     * name starts on Skip. */
    function nounDialog(found, { scan = false, where = 'the campaign' } = {}) {
      return new Promise(resolve => {
        hideTip();
        const cid = S.camp.id;
        // a Category, or else a tag: the detector's guess is either ("Person", "Religion")
        const tagOpts = [['', 'No category'], ...ENC_CATEGORIES.map(([, n, i]) => [n, `${i} ${n}`]),
          ...S.encTags.filter(t => !encCatNamed(t.name)).map(t => [t.name, `Tag: ${t.name}`])];
        const rows = found.map((f, i) => {
          const name = el('input', { value: f.term, maxlength: 150, 'aria-label': `Name for ${f.term}`, class: 'grow' });
          const tag = select(tagOpts, f.tag || '', { 'aria-label': `Category or tag for ${f.term}` });
          const secret = isGM() ? el('input', { type: 'checkbox', checked: f.secret, 'aria-label': `${f.term} is GM only` }) : null;
          // "Hoffmann" beside an entry for Gunther Hoffmann: it may be another name for that entry rather than a new one.
          const like = Nouns.related(f.term, S.encyclopedia);
          const aliasOf = like.length ? select(like.map(e => [e.id, e.name]), like[0].id, { 'aria-label': `Which entry ${f.term} is another name for` }) : null;
          const choices = [['add', 'Add', 'Add it to the Encyclopedia'], like.length ? ['alias', 'Alias', 'Another name for an entry that exists. It links to that entry from now on'] : null,
            ['ignore', 'Ignore', 'Never offer this word again. You can bring it back from the Encyclopedia tab'], ['skip', 'Skip', 'Not now: ask again next time']].filter(Boolean);
          const choice = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': `What to do with ${f.term}` },
            choices.map(([v, l, t]) => el('label', { 'data-tip': t }, el('input', { type: 'radio', name: `noun-${i}`, value: v, checked: v === (scan ? 'skip' : 'add') }), el('span', {}, l))));
          const asEntry = el('div', { class: 'row' }, name, tag,
            secret ? lockBox(secret, 'only GMs will see this entry. On when the name was found only in GM-only text') : null);
          const asAlias = aliasOf ? el('div', { class: 'row', hidden: true }, el('span', { class: 'small' }, 'Another name for'), aliasOf) : null;
          const row = el('div', { class: 'noun-row', 'data-term': f.term }, choice,
            el('div', { class: 'noun-what' }, asEntry, asAlias,
              f.where.length ? el('small', { class: 'muted' }, `Found in ${f.where.join(', ')}${f.count > 1 ? ` · ${f.count} times` : ''}`) : null));
          const pick = () => choice.querySelector('input:checked')?.value || 'skip';
          const sync = () => {
            const v = pick();
            row.classList.toggle('off', v !== 'add' && v !== 'alias');
            asEntry.hidden = v === 'alias';
            if (asAlias) asAlias.hidden = v !== 'alias';
          };
          choice.addEventListener('change', sync); sync();
          return { f, row, name, tag, secret, aliasOf, pick, set: v => { const r = choice.querySelector(`input[value=${v}]`); if (r) { r.checked = true; sync(); } } };
        });
        const all = v => rows.forEach(r => r.set(v));
        const d = el('dialog', { class: 'kit-dialog noun-dialog', 'aria-label': 'New names for the Encyclopedia' },
          el('form', { method: 'dialog' },
            el('h3', {}, scan ? '📖 Names missing from the Encyclopedia' : '📖 New names for the Encyclopedia'),
            el('p', { class: 'small muted' }, scan
              ? `The Feature Highlighter found ${found.length} name${found.length === 1 ? '' : 's'} in ${where} that ${found.length === 1 ? 'isn\'t' : 'aren\'t'} in the Encyclopedia. Pick Add for the ones to keep; Ignore stops a word being offered again.`
              : 'The Feature Highlighter found these in what you saved. Add puts one in the Encyclopedia, Ignore stops it being offered again, Skip asks next time.'),
            el('div', { class: 'row small' }, el('span', { class: 'muted' }, 'All:'), btn('Add', () => all('add'), 'small'), btn('Ignore', () => all('ignore'), 'small'), btn('Skip', () => all('skip'), 'small')),
            el('div', { class: 'noun-list' }, rows.map(r => r.row)),
            el('div', { class: 'kit-dialog-actions' },
              el('button', { value: 'save', class: 'primary', type: 'submit' }, 'Save choices'),
              el('button', { value: 'cancel', type: 'submit', 'data-tip': 'Close without adding or ignoring anything' }, 'Not now'))));
        d.addEventListener('cancel', () => { d.returnValue = 'cancel'; });
        d.addEventListener('close', async () => {
          d.remove();
          if (S.camp?.id !== cid) return resolve(false);
          if (d.returnValue !== 'save') { if (!scan) for (const r of rows) encSkipped.add(r.f.term); return resolve(false); }
          const adds = [], ignores = [];
          for (const r of rows) {
            const v = r.pick(), n = r.name.value.trim().replace(/\s+/g, ' ');
            if (v === 'ignore') ignores.push(r.f.term);
            if (v === 'skip' && !scan) encSkipped.add(r.f.term);
            if (v === 'alias') adds.push({ name: r.f.term, alias_of: Number(r.aliasOf.value) });
            if (v !== 'add' || !n) continue;
            const cat = encCatNamed(r.tag.value);
            adds.push({ name: n, is_secret: !!r.secret?.checked, category: cat, tags: r.tag.value && !cat ? [{ name: r.tag.value }] : [] });
            if (Nouns.keyOf(n) !== Nouns.keyOf(r.f.term)) ignores.push(r.f.term); // renamed: the word as found isn't offered again
          }
          try {
            let added = [], aliased = [];
            if (adds.length) ({ added, aliased } = await post('entries_add', { entries: adds }, cid));
            if (ignores.length) { await post('terms_ignore', { terms: ignores }, cid); S.encIgnored = [...S.encIgnored, ...ignores]; }
            if (added.length || aliased.length) {
              const list = S.encyclopedia.map(e => ({ ...e, aliases: [...(e.aliases || []), ...aliased.filter(a => a.id === e.id).map(a => a.alias)] }));
              S.encyclopedia = [...list, ...added.map(a => ({ id: a.id, name: a.name, aliases: [], is_secret: !!adds.find(x => x.name === a.name)?.is_secret, blank: true, preview: '' }))]
                .sort((a, b) => a.name.localeCompare(b.name));
            }
            if (added.length || aliased.length || ignores.length) {
              toast([added.length ? `Added ${added.length} to the Encyclopedia` : '', aliased.length ? `${aliased.length} other name${aliased.length === 1 ? '' : 's'} added` : '',
                ignores.length ? `${ignores.length} ignored` : ''].filter(Boolean).join(' · '));
              route();
            }
            resolve(true);
          } catch (err) { toast(err.message, true); resolve(false); }
        });
        document.body.append(d);
        d.showModal();
      });
    }

    /** Where each kind of text the detector reads lives, for "Mentioned in" and the full scan. */
    function sourceLabel(s) {
      const date = s.abs_day !== undefined ? E.fmtDate(cal(), s.abs_day, { noWeekday: true }) : '';
      const day = `#/c/${S.camp.id}/day/${s.abs_day}`;
      const shift = s.shift !== undefined ? shiftNames()[s.shift] || '' : '';
      return ({
        locations: [`${date}: Locations visited`, day], day_notes: [`${date}: Public notes`, day], day_gm_notes: [`${date}: Secret notes`, day],
        activity: [`${date}, ${shift}: activity`, day], shift_gm_notes: [`${date}, ${shift}: GM notes`, day], shift_note: [`${date}, ${shift}: a note`, day],
        event: [`${date}: event "${s.title}"`, day], event_note: [`${date}: a note on "${s.title}"`, day], reminder: [`${date}: reminder "${s.title}"`, day],
        entry: [`Encyclopedia: ${s.title}`, `#/c/${S.camp.id}/encyclopedia/${s.id}`], entry_gm_notes: [`Encyclopedia: ${s.title} (GM notes)`, `#/c/${S.camp.id}/encyclopedia/${s.id}`],
        downtime: [`${date}: ${s.title}`, `#/c/${S.camp.id}/downtime`], downtime_gm_notes: [`${date}: ${s.title} (GM notes)`, `#/c/${S.camp.id}/downtime`],
        holding: [`Party Holdings: ${s.title}`, `#/c/${S.camp.id}/holdings`], storage: [`Party Holdings: ${s.title} storage`, `#/c/${S.camp.id}/holdings`],
        gear: ['Party Holdings: Gear and Loot', `#/c/${S.camp.id}/holdings`], funds: ['Party Holdings: Party Funds', `#/c/${S.camp.id}/holdings`],
        tome: [`Library: ${s.title}`, `#/c/${S.camp.id}/library/${s.id}`],
        session: [`Sessions: ${s.title}`, `#/c/${S.camp.id}/sessions/${s.id}`], session_note: [`Sessions: ${s.title} (notes)`, `#/c/${S.camp.id}/sessions/${s.id}`],
      })[s.kind] || [s.kind, day];
    }
    /** The campaign's text for the detector: event, reminder and downtime titles, and short boxes like a holding's name, read as titles. */
    const scanSources = sources => sources.map(s => ({ ...s, title: !!s.short || ['event', 'reminder', 'downtime'].includes(s.kind), label: sourceLabel(s)[0] }));
    /** The full scan, or with only (a test of each source) and where (its name for the dialog) a scan of part of it. */
    async function fullScan(only = null, where = 'the campaign') {
      const { sources } = await api('encyclopedia_sources', { query: { cid: S.camp.id } });
      const found = Nouns.find(scanSources(only ? sources.filter(only) : sources), { ...detectorOpts(), ignored: S.encIgnored });
      if (!found.length) { toast(`No names missing: everything the Feature Highlighter finds in ${where} is in the Encyclopedia or ignored`); return; }
      await nounDialog(found.slice(0, 300), { scan: true, where });
    }
    /** A 🔍 Scan button for one entry or tome: the full scan, over only the text kept with it. */
    function scanOneBtn(what, only, where) {
      const b = btn('🔍 Scan', null, 'small', `Run the Feature Highlighter over just this ${what} and offer the names in it that are missing from the Encyclopedia`);
      b.addEventListener('click', busy(b, () => fullScan(only, where)));
      return b;
    }

    // an entry with a character sheet isn't blank: the sheet is what's written about it
    const entryBlank = e => !(e.notes || '').trim() && !(isGM() && (e.gm_notes || '').trim()) && !Object.keys(e.facts || {}).length && !S.encChars?.[e.id];
    /** The Encyclopedia tab: the entries down the left (Blank Entries first), the one picked on the right. sel: an entry
     * id, 'new' for a new entry, or nothing. A blank entry, or a new one, opens straight in its editor. */
    async function viewEncyclopedia(sel) {
      const r = await api('encyclopedia', { query: { cid: S.camp.id } });
      const entries = r.entries;
      S.encTags = r.tags || []; S.encIgnored = r.ignored || [];
      const rel = { list: r.relations || [], types: r.relation_types || [], entries };
      const conns = connIndex(rel);
      const files = { list: r.files || [], uploads: r.uploads || { ready: false } };
      S.encUploads = files.uploads;
      for (const e of entries) e.files = files.list.filter(f => f.parent_id === e.id);
      S.encyclopedia = entries.map(e => ({ id: e.id, name: e.name, category: e.category || null, facts: e.facts || {}, aliases: e.aliases || [], is_secret: e.is_secret, blank: entryBlank(e), preview: Nouns.plain(e.notes, 'html').replace(/\s+/g, ' ').trim().slice(0, 140),
        pic: e.files.find(f => f.kind === 'image' || (f.kind === 'embed' && !f.embed?.gone))?.url || null, token_url: e.token_url || null }));   // token_url: the picture its map pins wear
      S.encChars = r.characters || {};
      const chars = S.encChars, hasChars = Object.keys(chars).length > 0;
      // Each filter keeps what is unticked, so everything shows at first and a tag made later starts ticked.
      const st = vs().enc || (vs().enc = { q: '', tagsOff: new Set(), relsOff: new Set(), catsOff: new Set(), folded: new Set(['blank']) });
      if (st.near && !entries.some(e => e.id === st.near)) st.near = null;
      // Blank Entries starts folded; it opens while one of them is the entry open, so the list shows where you are
      const current0 = sel && sel !== 'new' ? entries.find(e => e.id === Number(sel)) : null;
      if (current0 && entryBlank(current0)) st.folded.delete('blank');
      // ?cat=<key> (the trail's Category step) shows that Category alone; the address then drops it, so Back is the list
      const qcat = new URLSearchParams(location.hash.split('?')[1] || '').get('cat');
      if (qcat !== null && !sel) {
        st.catsOff.clear();
        for (const k of [...ENC_CATEGORIES.map(c => c[0]), '']) if (k !== qcat) st.catsOff.add(k);
        try { history.replaceState(history.state, '', `#/c/${S.camp.id}/encyclopedia`); } catch { /* fine */ }
      }
      const current = sel === 'new' ? { tags: [] } : entries.find(e => e.id === Number(sel)) || null;
      const href = id => `#/c/${S.camp.id}/encyclopedia${id ? `/${id}` : ''}`;

      // --- the list
      const hay = new Map(entries.map(e => [e, [...Nouns.namesOf(e), encCat(e.category)?.[1] || '', ...Object.values(e.facts || {}), ...(e.tags || []).map(t => t.name), Nouns.plain(e.notes, 'html'), isGM() ? Nouns.plain(e.gm_notes, 'html') : '',
        ...conns.get(e.id).flatMap(c => [c.label, c.other.name]), ...files.list.filter(f => f.parent_id === e.id).flatMap(f => [f.name, f.caption || ''])].join('\n').toLowerCase()]));
      // The connection labels in use, as seen from either end: "has resident" and "resident of".
      const relUsed = new Map();
      for (const list of conns.values()) for (const c of list) relUsed.set(c.label.toLowerCase(), { name: c.label, color: c.type.color });
      const used = tagsOf(entries).sort((a, b) => a.name.localeCompare(b.name));
      const nearRow = el('div', { class: 'row small' });
      const search = el('input', { type: 'search', value: st.q, placeholder: 'Search names, notes and tags', 'aria-label': 'Search the Encyclopedia' });
      const lists = el('div', { class: 'enc-lists' });
      const byId = new Map(entries.map(e => [e.id, e]));
      const ctx = { rel, conns, entries, st, files, draw: null,
        web: opts => WebView.open({ conns, byId, href, campaignName: S.camp.name, ...opts }) };
      // Each entry is a small card: its name, its other names under it, and its tags along the bottom.
      const starred = new Set(starsOf('entry'));
      const item = (e, depth = 0) => el('a', { style: depth ? { marginLeft: `${Math.min(depth, 4) * 14}px` } : null, 'data-depth': depth || null, class: 'enc-item enc-card has-star' + (current?.id === e.id ? ' on' : '') + (starred.has(e.id) ? ' starred' : ''), href: href(e.id), 'aria-current': current?.id === e.id ? 'page' : null },
        itemStar('entry', e.id, e.name, { inLink: true }),
        el('span', { class: 'enc-name' }, e.is_secret ? el('span', { 'data-tip': 'GM only' }, '🔒 ') : null, e.name,
          chars[e.id]?.sheet_visible ? el('span', { class: 'enc-sheet', role: 'link', tabindex: 0, 'aria-label': `Open ${e.name}'s sheet`, 'data-tip': 'Open the character sheet',
            onclick: ev => { ev.preventDefault(); ev.stopPropagation(); location.hash = `#/c/${S.camp.id}/characters/${chars[e.id].id}`; },
            onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); location.hash = `#/c/${S.camp.id}/characters/${chars[e.id].id}`; } } }, ' 📜') : null),
        e.aliases?.length ? el('small', { class: 'enc-alias' }, `also ${e.aliases.join(', ')}`) : null,
        e.tags?.length ? el('span', { class: 'etags' }, e.tags.map(tagChip)) : null);
      // Each entry's keys for each filter; '' is "none" (no Category, no tags, no connections).
      const keys = new Map(entries.map(e => [e, {
        cat: [e.category || ''],
        tag: e.tags?.length ? e.tags.map(t => t.name.toLowerCase()) : [''],
        rel: conns.get(e.id).length ? [...new Set(conns.get(e.id).map(c => c.label.toLowerCase()))] : [''],
      }]));
      const offOf = { cat: st.catsOff, tag: st.tagsOff, rel: st.relsOff };
      /** Whether e passes every filter but skip's (so each dropdown counts what ticking an option would add). */
      const passes = (e, skip) => {
        const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.every(w => hay.get(e).includes(w))) return false;
        if (st.near && e.id !== st.near && !conns.get(e.id).some(c => c.other.id === st.near)) return false;
        if (st.kind && st.kind !== 'all' && chars[e.id]?.kind !== st.kind) return false;
        return Object.entries(offOf).every(([f, off]) => f === skip || keys.get(e)[f].some(k => !off.has(k)));
      };
      const countBy = f => {
        const n = new Map();
        for (const e of entries) if (passes(e, f)) for (const k of keys.get(e)[f]) n.set(k, (n.get(k) || 0) + 1);
        return n;
      };
      const catPick = multiPick('Category', 'categories', st.catsOff, () => draw());
      const tagPick = multiPick('Tags', 'tags', st.tagsOff, () => draw());
      const relPick = multiPick('Connections', 'connections', st.relsOff, () => draw());
      catPick.node.classList.add('enc-catpick'); tagPick.node.classList.add('enc-tagpick'); relPick.node.classList.add('enc-relpick');
      const clearAll = btn('Show all', () => { for (const off of Object.values(offOf)) off.clear(); st.q = search.value = ''; st.near = null; st.kind = 'all'; draw(); }, 'small', 'Clear the search and every filter');
      // PCs and NPCs: the entries with a character sheet of each kind
      const kindSeg = hasChars ? el('div', { class: 'seg enc-kinds', role: 'group', 'aria-label': 'Characters' }) : null;
      const drawKinds = () => kindSeg?.replaceChildren(...[['all', 'All', 'Every entry'], ['pc', 'PCs', 'Only entries with a PC\'s sheet'], ['npc', 'NPCs', 'Only entries with an NPC\'s sheet']].map(([k, l, t]) =>
        btn(l, () => { st.kind = k; draw(); }, (st.kind || 'all') === k ? 'small on' : 'small', t)));
      const filters = el('div', { class: 'enc-filters', id: 'enc-filters' }, kindSeg, catPick.node, used.length ? tagPick.node : null, relUsed.size ? relPick.node : null, clearAll);
      // The filters wait behind one Filters button beside the search, so the list starts near the top of the column; the
      // button carries a count of the filters in force, and the chips under it say what they are. Open stays open while
      // you move between entries (st), and closes again on a new visit.
      const fcount = el('span', { class: 'count-badge enc-fcount', hidden: true });
      const filterBtn = el('button', { type: 'button', class: 'button enc-filterbtn', 'aria-expanded': String(!!st.filtersOpen), 'aria-controls': 'enc-filters',
        'data-tip': 'Narrow the list: characters, Category, tags and connections',
        onclick: () => { st.filtersOpen = !st.filtersOpen; filters.hidden = !st.filtersOpen; filterBtn.setAttribute('aria-expanded', String(!!st.filtersOpen)); } },
        'Filters ', fcount, el('span', { 'aria-hidden': 'true' }, ' ▾'));
      filters.hidden = !st.filtersOpen;
      const searchRow = el('div', { class: 'enc-search-row' }, search, filterBtn);
      // The filters in force, one chip each, with ✕ to drop it: so a short list says why it is short
      const chips = el('div', { class: 'fchips', role: 'group', 'aria-label': 'Filters in force' });
      const chipX = (fn, what) => { const b = btn('✕', fn, 'fchip-x', what); b.setAttribute('aria-label', what); return b; };
      const chipFor = (label, off, list) => {
        if (!off.size) return null;
        const on = list.filter(o => !off.has(o.key));
        if (on.length === list.length) return null;
        const what = !on.length ? 'none' : on.length <= 3 ? on.map(o => o.name).join(', ') : `${on.length} of ${list.length}`;
        return el('span', { class: 'fchip' }, el('b', {}, `${label}:`), ` ${what}`,
          chipX(() => { off.clear(); draw(); }, `Drop the ${label} filter`));
      };
      const draw = () => {
        const shown = entries.filter(e => passes(e));
        const blank = shown.filter(entryBlank);
        const section = (key, title, list, tipText) => {
          const folded = st.folded.has(key);
          const head = el('button', { type: 'button', class: 'enc-fold', 'aria-expanded': String(!folded), onclick: () => { folded ? st.folded.delete(key) : st.folded.add(key); draw(); } },
            title);
          return el('section', { class: key === 'blank' ? 'enc-blank' : null, 'data-cat': key }, el('h3', {}, head, tipText ? tip(tipText) : null), folded ? [] : key === 'location' ? nested(list).map(([e, d]) => item(e, d)) : list.map(e => item(e)));
        };
        // Locations: a place sits under the place it is inside, when both are listed
        const nested = list => {
          const inList = new Set(list.map(e => e.id)), byId = new Map(list.map(e => [e.id, e])), done = new Set(), out = [];
          const kidsOf = id => placeChildren(conns, id).filter(c => inList.has(c.id)).map(c => byId.get(c.id));
          const put = (e, d) => { if (done.has(e.id)) return; done.add(e.id); out.push([e, d]); for (const k of kidsOf(e.id)) put(k, d + 1); };
          for (const e of list) if (!placeParents(conns, e.id).some(x => inList.has(x.id))) put(e, 0);
          for (const e of list) put(e, 0);   // whatever a loop left out
          return out;
        };
        const of = entries.length !== shown.length ? ` of ${entries.length}` : '';
        // Grouped by Category, in the order they are listed, then the entries with none.
        const groups = [...ENC_CATEGORIES, ['', 'No category', '']].map(([k, name, icon]) => [k, `${icon ? `${icon} ` : ''}${name}`, shown.filter(e => (e.category || '') === k)]).filter(g => g[2].length);
        const onlyNone = groups.length === 1 && groups[0][0] === '';
        lists.replaceChildren(...clean([
          // Blank Entries starts folded (st.folded), with a red count of the backlog, so the GM sees how many are waiting
          blank.length ? section('blank', ['Blank Entries', el('span', { class: 'count-badge', 'aria-label': `${blank.length} blank` }, String(blank.length))], blank,
            'Entries with nothing written about them yet, such as names just added by the Feature Highlighter. Open one to describe it') : null,
          shown.length ? el('p', { class: 'small muted enc-count' }, `${shown.length}${of} entries`) : null,
          shown.length && groups.length && !onlyNone ? groups.map(([k, title, list]) => section(k, `${title} (${list.length})`, list))
            : shown.length ? section('all', `All entries (${shown.length}${of})`, shown)
            : el('p', { class: 'muted small' }, entries.length ? 'Nothing matches. Clear the search or the filters to see more.'
              : 'No entries yet. Add one, or scan the campaign for names that are missing.')]));
        const cats = countBy('cat'), tags = countBy('tag'), rels = countBy('rel');
        catPick.update([...ENC_CATEGORIES, ['', 'No category']].map(([k, name]) => ({ key: k, name, count: cats.get(k) || 0 })));
        tagPick.update([...used.map(t => ({ key: t.name.toLowerCase(), name: t.name, color: t.color })), { key: '', name: 'No tags' }].map(o => ({ ...o, count: tags.get(o.key) || 0 })));
        relPick.update([...[...relUsed].sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([k, t]) => ({ key: k, name: t.name, color: t.color })), { key: '', name: 'No connections' }]
          .map(o => ({ ...o, count: rels.get(o.key) || 0 })));
        clearAll.hidden = shown.length === entries.length;
        const catList = [...ENC_CATEGORIES, ['', 'No category']].map(([key, name]) => ({ key, name }));
        const tagList = [...used.map(t => ({ key: t.name.toLowerCase(), name: t.name })), { key: '', name: 'No tags' }];
        const relList = [...[...relUsed].map(([key, t]) => ({ key, name: t.name })), { key: '', name: 'No connections' }];
        chips.replaceChildren(...clean([
          st.q.trim() ? el('span', { class: 'fchip' }, el('b', {}, 'Search:'), ` "${st.q.trim()}"`, chipX(() => { st.q = search.value = ''; draw(); }, 'Clear the search')) : null,
          chipFor('Category', st.catsOff, catList), chipFor('Tags', st.tagsOff, tagList), chipFor('Connections', st.relsOff, relList),
          st.kind && st.kind !== 'all' ? el('span', { class: 'fchip' }, el('b', {}, st.kind === 'pc' ? 'PCs only' : 'NPCs only'), chipX(() => { st.kind = 'all'; draw(); }, 'Show every entry')) : null]));
        chips.hidden = !chips.childElementCount;
        fcount.textContent = String(chips.childElementCount); fcount.hidden = !chips.childElementCount;
        fcount.setAttribute('aria-label', `${chips.childElementCount} in force`);
        filterBtn.classList.toggle('filtered', chips.childElementCount > 0);
        drawKinds();
        kindSeg?.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.classList.contains('on'))));
        const near = st.near && entries.find(e => e.id === st.near);
        nearRow.hidden = !near;
        nearRow.replaceChildren(...(near ? [el('span', { class: 'muted' }, 'Connected to'), el('strong', {}, near.name),
          btn('× Clear', () => { st.near = null; draw(); }, 'small', 'Show every entry again')] : []));
      };
      ctx.draw = draw;
      search.addEventListener('input', () => { st.q = search.value; draw(); });
      draw();
      const scanBtn = btn('🔍 Scan campaign', null, '', 'Run the Feature Highlighter over everything written in the campaign (notes, events, reminders, Locations visited, downtime, Party Holdings and the Library) and offer the names that are missing');
      scanBtn.addEventListener('click', busy(scanBtn, () => fullScan()));
      const ignored = S.encIgnored.length ? el('details', { class: 'enc-ignored' },
        el('summary', { class: 'small' }, `Ignored words (${S.encIgnored.length})`),
        el('p', { class: 'small muted' }, isGM() ? 'Words the GMs told the Feature Highlighter not to offer. Restore one to have it offered again.'
          : 'Words the players told the Feature Highlighter not to offer. Restore one to have it offered again.'),
        el('div', { class: 'enc-ignored-list' }, S.encIgnored.map(t => el('span', { class: 'enc-ignored-word' }, t, ' ',
          btn('Restore', async () => {
            try { await post('term_restore', { term: t }, S.camp.id); S.encIgnored = S.encIgnored.filter(x => x !== t); route(); } catch (err) { toast(err.message, true); }
          }, 'small', `Have the Feature Highlighter offer "${t}" again`))))) : null;
      // --- the entry picked, or the newest ones to start from
      const reader = el('section', {});
      const startCard = e => el('a', { class: 'enc-card lp-start-item', href: href(e.id) }, el('span', { class: 'enc-name' }, e.name),
        encCat(e.category) ? el('small', { class: 'enc-alias' }, `${encCat(e.category)[2]} ${encCat(e.category)[1]}`) : null);
      if (!current) readerEmpty(reader, { lead: entries.length ? 'Pick an entry to read it.' : 'Nothing here yet.',
        title: 'Newest', start: entries.filter(e => !entryBlank(e)).sort((a, b) => b.id - a.id).slice(0, 5).map(startCard),
        // the ones this person starred, newest star first
        more: [{ title: '★ Starred', cls: 'lp-starred', start: starsOf('entry').reverse().map(id => byId.get(id)).filter(Boolean).map(startCard) }],
        help: 'When you save a note, an event, a reminder, a day\'s Locations visited, a downtime card, a holding or a tome, the Feature Highlighter offers any new names it finds: capitalized words, words in bold, italics or underline, and words set apart *like this* or in "quote marks".' });
      else if (!current.id || entryBlank(current)) reader.append(entryEditor(current, ctx));
      else reader.append(...entryView(current, ctx));
      // The list and the entry swap widths with Wide view, or the list folds away with Hide list, remembered in this browser.
      mount(...campaignHeader('encyclopedia'), listPage({ title: 'Encyclopedia', picked: !!current,
        tipText: 'The people, places, items, groups and the like that turn up in play. Every name here is linked wherever it is written in the campaign. Everyone can add entries and write their Public notes; GM notes are for GMs only',
        add: el('a', { class: 'button primary new-btn', href: href('new'), 'data-tip': 'Start an entry by hand' }, '+ New entry'),
        more: [scanBtn, [...conns.values()].some(l => l.length) ? btn('🕸 Campaign web', () => ctx.web({ center: null }), '', 'Draw every connection in the Encyclopedia as a web you can pan, zoom and filter by kind') : null, btn('⬇ Export…', () => exportLore(entries, conns, entries.filter(e => passes(e))), '', 'Download the Encyclopedia for a virtual tabletop or a wiki: Markdown pages with their pictures, or a Foundry VTT journal. It holds only what you can see here')],
        hide: { key: 'chronicle:enchide' },
        wide: { key: 'chronicle:encwide', tips: ['Widen the list to see more of the Encyclopedia at once, and narrow the entry', 'Give the entry its room back and narrow the list'] },
        top: [searchRow, filters, chips, nearRow], list: el('div', {}, lists, ignored, isGM() ? relationKinds(rel) : null), reader }));
    }

    /** The campaign's text that names entry e (encyclopedia_sources with names: only the sources containing one), asked
     * once for an entry's page, which shows it twice ("Mentioned in", "Where it was found"). */
    let namingCache = null;
    function sourcesNaming(e) {
      const names = Nouns.namesOf(e), key = `${S.camp.id}|${S.camp.changed}|${JSON.stringify(names)}`;
      if (namingCache?.key !== key || Date.now() - namingCache.at > 15000)
        namingCache = { key, at: Date.now(), p: api('encyclopedia_sources', { query: { cid: S.camp.id, names: JSON.stringify(names) } }) };
      namingCache.p.catch(() => { namingCache = null; });
      return namingCache.p;
    }
    /** Delete for entry e, for a GM or whoever added it: on its page and in its editor, so a blank entry, which opens
     * straight in its editor, can go without being written in first. */
    function deleteEntryBtn(e) {
      if (!e.id || !(isGM() || e.created_by === S.user.id)) return null;
      return btn('Delete', async () => {
        if (!await confirmDialog(`Delete "${e.name}" from the Encyclopedia?`, { ok: 'Delete', danger: true })) return;
        try { await post('entry_delete', { id: e.id }, S.camp.id); location.hash = `#/c/${S.camp.id}/encyclopedia`; } catch (err) { toast(err.message, true); }
      }, 'small danger', 'Delete this entry. Its name stays in the text it was found in');
    }
    /** The character strip under the name: PC or NPC, who plays it, the game and its Summary fields, the whole strip
     * opening the sheet; nothing of it for members the sheet is hidden from. (The portrait is the page's, above.) */
    function characterCard(e) {
      const ch = S.encChars?.[e.id] || null;
      if (!ch?.sheet_visible) return null;
      // an NPC's stat block shows in full, with its tracks and rolls (static/statblock.js), in place of the strip
      if (ch.statblock && typeof Sheets !== 'undefined' && typeof StatBlock !== 'undefined') return Sheets.entryBlock(ch, e.name);
      const facts = (ch.summary || []).filter(f => f.value !== null && f.value !== '' && typeof f.value !== 'object');
      return el('a', { class: 'card enc-character', href: `#/c/${S.camp.id}/characters/${ch.id}`, 'data-tip': 'Open the character sheet' },
        el('span', { class: `chip kind-${ch.kind}` }, ch.kind === 'npc' ? 'NPC' : 'PC'),
        ch.kind === 'pc' && ch.owner ? el('span', {}, `Played by ${ch.owner.name}`) : null,
        el('span', { class: 'muted small' }, ch.game),
        facts.map(f => el('span', { class: 'small enc-fact' }, `${f.label}: ${f.value}`)));
    }
    /** What the page calls the entry, over its name: its character's kind, else its Category. */
    function entryKind(e) {
      const ch = S.encChars?.[e.id] || null;
      if (ch) return ch.kind === 'pc' ? 'Player character' : 'Non-player character';
      return encCat(e.category)?.[1] || 'Entry';
    }
    /** The picture the page leads with: the portrait picked on the character's sheet, else the entry's first picture. */
    function entryPic(e) {
      const ch = S.encChars?.[e.id] || null;
      return ch?.pic || e.pic || (e.files || []).find(f => f.kind === 'image' || (f.kind === 'embed' && !f.embed?.gone))?.url || null;
    }
    /** The ⋯ beside an entry's everyday buttons (Open sheet, Edit): the rarer actions wait behind it, with Delete last. */
    function entryMenu(e, items, last = null) {
      const list = clean(items);
      if (last) list.push(list.length ? el('hr') : null, last);
      return list.filter(Boolean).length ? KIT.menu({ label: '⋯', ariaLabel: `More for ${e.name}`, tip: 'More: link a member, copy as handout, scan, history and the like', items: list.filter(Boolean), cls: 'more-menu' }) : null;
    }
    /** An entry's tools, on its page and in its editor alike: Copy as handout and the scan for its name. */
    function entryTools(e, ctx) {
      return [btn('📋 Copy as handout', () => copyHandout(e, ctx), 'small', 'Copy this entry, formatted, to paste into a Roll20 handout, an Owlbear Rodeo note or a Foundry journal. GM notes and GM-only paragraphs are left out. In the editor it copies the entry as last saved'),
        scanOneBtn('entry', s => s.kind.startsWith('entry') && s.id === e.id, `"${e.name}"`),
        isGM() && e.is_secret ? btn('🔓 Reveal entry', async () => {
          const v = await KIT.dialog({ title: 'Reveal this entry to the players?', message: `${e.name} stops being GM only: players see it, its public notes and its pictures that aren't GM only from now on. GM notes and GM-only paragraphs stay hidden.`,
            buttons: [{ value: 'log', label: 'Reveal and log it today', cls: 'primary', focus: true }, { value: 'quiet', label: 'Just reveal' }, { value: 'cancel', label: 'Cancel' }] });
          if (v !== 'log' && v !== 'quiet') return;
          try {
            await post('item_reveal', { kind: 'entry', id: e.id, log: v === 'log' }, S.camp.id);
            toast(v === 'log' ? 'Revealed, and logged on today\'s events' : 'Revealed to the players');
            route();
          } catch (err) { toast(err.message, true); }
        }, 'small', 'Make this GM-only entry public: players see it from now on, and you can note it as an event on the current day') : null,
        isGM() ? btn('🕘 History', () => HistoryView.open({ kind: 'entry', ref: e.id, title: e.name, cid: S.camp.id, api, post, onRestore: route }), 'small', 'Earlier versions of this entry, what each save changed, and Restore. GMs only') : null];
    }
    /** The editor, with everything the entry's page offers: its tools, its character card and its connections. */
    function entryEditor(e, ctx) {
      return entryForm(e, e.id ? { tools: entryTools(e, ctx), extra: [characterCard(e), connectionsCard(e, ctx)] } : {});
    }
    /** The sentences across the campaign that name the entry, as the page's highlights: each linked to where it was
     * written, with the other entries in it linked inline. Filled in once the sources arrive; gone when there are none. */
    function highlights(e, others) {
      const box = el('div', { class: 'enc-highlights', hidden: true }, el('h4', { class: 'enc-kicker' }, 'Across the campaign',
        tip('Sentences written anywhere in the campaign that name this entry, newest last. Each one links to where it was written')));
      sourcesNaming(e).then(({ sources }) => {
        const names = Nouns.namesOf(e), rows = [];
        for (const s of sources) {
          if (s.kind.startsWith('entry') && s.id === e.id) continue;
          const [label, to] = sourceLabel(s);
          for (const q of Nouns.excerpts(Nouns.plain(s.text, s.format), names).slice(0, 2)) {
            if (rows.length >= 8) break;
            rows.push(el('li', {}, s.secret ? el('span', { class: 'enc-hl-lock', 'data-tip': 'From GM-only text' }, '🔒 ') : null, ...others.text(q), ' ',
              el('a', { href: to, class: 'enc-hl-src small muted' }, label)));
          }
        }
        if (!rows.length) { box.remove(); return; }
        box.append(el('ul', {}, rows));
        box.hidden = false;
      }).catch(() => box.remove());
      return box;
    }
    function entryView(e, ctx) {
      const box = el('div', { class: 'enc-mentioned' }, el('h4', {}, 'Mentioned in'), el('p', { class: 'muted small' }, 'Looking…'));
      sourcesNaming(e).then(({ sources }) => {
        const linker = Nouns.linker([e], () => null), seen = new Set(), list = [];
        for (const s of sources) {
          if (s.kind.startsWith('entry') && s.id === e.id) continue;
          if (!linker.mentions(Nouns.plain(s.text, s.format)).length) continue;
          const [label, to] = sourceLabel(s);
          if (seen.has(label)) continue;
          seen.add(label); list.push(el('li', {}, el('a', { href: to }, label)));
        }
        box.replaceChildren(el('h4', {}, 'Mentioned in', tip('Every place in the campaign where this name is written, that you can see')),
          list.length ? el('ul', { class: 'enc-where' }, list.slice(0, 100)) : el('p', { class: 'muted small' }, 'Nowhere yet.'));
      }).catch(() => box.lastChild.replaceWith(el('p', { class: 'muted small' }, 'Could not look that up just now.')));
      // An entry's own name isn't linked in its notes.
      const others = Nouns.linker(S.encyclopedia.filter(x => x.id !== e.id), (x, text) => el('a', { class: 'enc-link', href: `#/c/${S.camp.id}/encyclopedia/${x.id}`, 'data-tip': `${x.name}: open it in the Encyclopedia`, 'data-tip-img': x.pic || null }, text));
      const note = html => others.tree(RichText.view(html, 'html'));
      const publicNote = html => revealButtons(note(html), 'entry', e.id);
      const ch = S.encChars?.[e.id] || null;
      const sheetHref = ch ? `#/c/${S.camp.id}/characters/${ch.id}` : null;
      const canSheet = isGM() && typeof Sheets !== 'undefined';
      // The head: the round portrait disc (the character sheet's) down the left; the kind, the name and the buttons to
      // its right. Open sheet (or Edit, for an entry with no sheet) is the one everyday button; Edit stays beside it,
      // and the rest wait in the ⋯ menu.
      const pic = entryPic(e) || e.token_url || null;   // the sheet's portrait, else the entry's first picture, else its token's
      // Fit in the circle (static/discpic.js): for a GM, the character's player, or whoever added the picture to the entry
      const picId = DiscPic.fileId(pic);
      const canFit = picId && (isGM() || (ch?.owner && ch.owner.id === S.user?.id)
        || (e.files || []).some(f => f.id === picId && f.created_by === S.user?.id));
      const fitBtn = canFit ? btn('⤢ Fit the picture in the circle', async () => {
        try { if (await DiscPic.frame(pic, (a, body) => post(a, body, S.camp.id))) { toast('Picture framed'); route(); } } catch (err) { toast(err.message, true); }
      }, 'small', 'Move and zoom the picture inside its round disc, so the face shows: on this page, the character sheet and the map') : null;
      // a stat block is on the page itself, with its own Full stat block, so Edit stays the head's main button
      const openSheet = ch?.sheet_visible && !ch.statblock;
      const edit = btn('Edit', ev => ev.currentTarget.closest('.enc-detail').replaceChildren(entryEditor(e, ctx)), openSheet ? 'small' : 'small primary', 'Change this entry');
      const addBlock = () => btn('Add stat block', () => Sheets.addStatBlock(e).catch(err => toast(err.message, true)), 'small', 'Give this person a stat block: their numbers in the way the campaign\'s game writes up an NPC, shown on this page');
      const actions = el('div', { class: 'row enc-actions' },
        openSheet ? el('a', { class: 'button small primary', href: sheetHref, 'data-tip': `Open ${e.name}'s character sheet` }, 'Open sheet') : null,
        edit,
        !ch && canSheet && e.category === 'person' ? addBlock() : null,
        assistantButton(),
        entryMenu(e, [
          !ch && canSheet && !e.category ? addBlock() : null,
          !ch && canSheet && (!e.category || e.category === 'person')
            ? btn('Add character sheet', () => Sheets.addToEntry(e).catch(err => toast(err.message, true)), 'small', 'Give this person a character sheet, for an NPC with stats') : null,
          canSheet && (ch || !e.category || e.category === 'person')
            ? btn('Link a member…', () => Sheets.linkMember(e).catch(err => toast(err.message, true)), 'small', 'Say which member of the campaign plays this person: it becomes their character (a sheet is made if it has none)') : null,
          e.is_secret ? null : pinButton({ kind: 'entry', id: e.id }),
          fitBtn,
          ...entryTools(e, ctx)], deleteEntryBtn(e)));
      // The disc: the picture, or (like a sheet with no portrait) the kind's icon or the name's initials. With a picture
      // it is a button that grows the disc; pressed again, Escape or a tap anywhere else shrinks it (style.css, .enc-disc).
      const initials = String(e.name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
      const face = pic ? DiscPic.disc(pic, 'character-pic big', { alt: `Picture of ${e.name}` })
        : el('span', { class: 'character-pic character-initials big' + (encCat(e.category) ? ' enc-icon' : ''), 'aria-hidden': 'true' }, encCat(e.category)?.[2] || initials);
      let outside = null;
      const setBig = on => {
        disc.setAttribute('aria-pressed', String(on));
        if (outside) { document.removeEventListener('pointerdown', outside, true); outside = null; }
        if (on) { outside = ev => { if (!disc.contains(ev.target)) setBig(false); }; document.addEventListener('pointerdown', outside, true); }
      };
      const disc = pic ? el('button', { type: 'button', class: 'enc-disc', 'aria-label': 'Enlarge the picture', 'aria-pressed': 'false',
        onclick: () => setBig(disc.getAttribute('aria-pressed') !== 'true'),
        onkeydown: ev => { if (ev.key === 'Escape' && disc.getAttribute('aria-pressed') === 'true') { ev.stopPropagation(); setBig(false); } } }, face)
        : el('span', { class: 'enc-disc' }, face);
      const head = el('header', { class: 'enc-hero' },
        el('div', { class: 'enc-hero-top' },
          disc,
          el('div', { class: 'enc-hero-head' },
            el('div', { class: 'enc-kicker enc-kind' }, entryKind(e), e.is_secret ? secretTag() : null),
            el('div', { class: 'row spread enc-title-row' },
              // the star sits beside the heading, not in it, so the heading's name stays the entry's
              el('div', { class: 'title-star' }, el('h2', {}, e.name), itemStar('entry', e.id, e.name)),
              actions))),
        characterCard(e),
        e.tags?.length ? el('div', { class: 'etags' }, e.tags.map(tagChip)) : null,   // the Category is the kicker over the name
        e.aliases?.length ? el('div', { class: 'small' }, el('span', { class: 'muted' }, 'Also called '), e.aliases.join(', ')) : null,
        placeIn(e, ctx),
        mapLinks('entry_id', e.id),
        facts(e),
        // the Public notes read as the entry's summary beside the portrait, the highlights after them
        el('div', { class: 'notepanel public' }, el('h4', {}, 'Public notes', tip('Everyone in the campaign can read these')),
          (e.notes || '').trim() ? publicNote(e.notes) : el('p', { class: 'muted' }, 'Nothing written yet.')),
        highlights(e, others));
      return clean([
        trail(['Encyclopedia', `#/c/${S.camp.id}/encyclopedia`], encCat(e.category) ? [encCat(e.category)[1], `#/c/${S.camp.id}/encyclopedia?cat=${encodeURIComponent(e.category)}`] : null, [e.name]),
        head,
        isGM() ? el('div', { class: 'notepanel secret' }, el('h4', {}, '🔒 GM notes', tip('Only GMs ever see these. The server never sends them to players')),
          (e.gm_notes || '').trim() ? note(e.gm_notes) : el('p', { class: 'muted' }, 'Nothing written yet.')) : null,
        connectionsCard(e, ctx),
        placesInside(e, ctx),
        placeVisits(e, ctx),
        questSessions(e, ctx),
        root.EconomyTab?.favoursBox ? root.EconomyTab.favoursBox({ entry_id: e.id }) : null,   // favours owed to or by this one (static/economy-tab.js)
        e.author ? el('small', { class: 'muted' }, 'Added by ', byline(e)) : null,
        attachmentsCard('encyclopedia', e.id, e.files || [], { uploads: S.encUploads, secret: e.is_secret, name: e.name }),
        box]);
    }

    // ---- places inside places: the "Contains" / "Located in" connection read as a tree, with no second way to say it
    const sameLabel = (c, l) => c.label.toLowerCase() === l;
    const placeParents = (conns, id) => (conns.get(id) || []).filter(c => sameLabel(c, 'located in')).map(c => c.other);
    const placeChildren = (conns, id) => (conns.get(id) || []).filter(c => sameLabel(c, 'contains')).map(c => c.other).sort((a, b) => a.name.localeCompare(b.name));
    /** What e is inside, outermost first, following the first "Located in" at each step (a loop stops where it closes). */
    function placeChain(conns, e) {
      const chain = [], seen = new Set([e.id]);
      for (let at = e; chain.length < 8;) {
        const up = placeParents(conns, at.id).find(x => !seen.has(x.id));
        if (!up) break;
        seen.add(up.id); chain.unshift(up); at = up;
      }
      return chain;
    }
    /** Everything inside e, however deep, each once. */
    function placeWithin(conns, e) {
      const out = new Map(), walk = (x, depth) => {
        for (const c of placeChildren(conns, x.id)) if (c.id !== e.id && !out.has(c.id) && depth < 8) { out.set(c.id, c); walk(c, depth + 1); }
      };
      walk(e, 0);
      return [...out.values()];
    }
    const placeLink = x => el('a', { class: 'enc-link' + (x.is_secret ? ' secret' : ''), href: `#/c/${S.camp.id}/encyclopedia/${x.id}` }, x.is_secret ? '🔒 ' : null, x.name);
    /** Where a place inside `outer` would be pinned: the map outer's pin opens (a town's own map), else the map outer is
     * pinned on, centred on it. null when outer has no pin. */
    function pinMapFor(outer) {
      const pins = (S.mapIndex || []).filter(p => p.entry_id === outer.id);
      const opens = pins.find(p => p.opens);
      if (opens) return { href: `#/c/${S.camp.id}/maps/${opens.opens.id}`, name: opens.opens.name };
      return pins[0] ? { href: `#/c/${S.camp.id}/maps/${pins[0].map_id}?pin=${pins[0].pin_id}`, name: pins[0].map_name } : null;
    }
    const withPlace = (href, id) => href + (href.includes('?') ? '&' : '?') + `place=${id}`;
    /** "In Empire › Reikland" under an entry's name; and, for a place with no pin of its own, the map the nearest place
     * it is inside sits on, with Pin it there for a GM. */
    function placeIn(e, ctx) {
      const chain = placeChain(ctx.conns, e);
      if (!chain.length) return null;
      const pinned = (S.mapIndex || []).some(p => p.entry_id === e.id);
      const near = pinned ? null : [...chain].reverse().map(x => [x, pinMapFor(x)]).find(([, m]) => m);
      return el('div', { class: 'small enc-inside' }, el('span', { class: 'muted', 'data-tip': 'What this is inside, from its "Located in" connections, outermost first' }, 'In '),
        chain.flatMap((x, i) => [i ? el('span', { class: 'muted', 'aria-hidden': 'true' }, ' › ') : null, placeLink(x)]),
        near ? el('span', { class: 'enc-inside-map' }, el('span', { class: 'muted' }, ' · '),
          el('a', { href: near[1].href, 'data-tip': `${e.name} has no pin. ${near[0].name} is on this map` }, `🗺 ${near[1].name}`),
          isGM() ? [' ', el('a', { class: 'button small', href: withPlace(near[1].href, e.id), 'data-tip': `Open ${near[1].name} and click where ${e.name} is to pin it` }, '📍 Pin it there')] : null) : null);
    }
    /** On a Location's page (or any entry that contains others): what is inside it as a tree, and + Place inside. */
    function placesInside(e, ctx) {
      const kids = placeChildren(ctx.conns, e.id);
      if (!kids.length && e.category !== 'location') return null;
      const seen = new Set([e.id]);
      const tree = (list, depth) => el('ul', { class: 'enc-tree' }, list.filter(x => !seen.has(x.id)).map(x => {
        seen.add(x.id);
        const below = depth < 6 ? placeChildren(ctx.conns, x.id).filter(y => !seen.has(y.id)) : [];
        return el('li', { 'data-id': x.id }, encCat(x.category)?.[2] ? `${encCat(x.category)[2]} ` : null, placeLink(x), below.length ? tree(below, depth + 1) : null);
      }));
      const add = e.category === 'location' ? btn('+ Place inside', async () => {
        const name = (await promptDialog(`Name a place inside ${e.name}. It is added as a Location, connected as "Located in" ${e.name}.`, { title: 'Place inside', ok: 'Add', placeholder: 'e.g. The Grey Lady inn' }) || '').trim();
        if (!name) return;
        try {
          const made = await post('entry_save', { name, category: 'location', is_secret: !!e.is_secret }, S.camp.id);
          await post('relations_save', { entry_id: e.id, type: { label: 'Contains', inverse_label: 'Located in' }, add: [made.id] }, S.camp.id);
          await loadCampaign(S.camp.id);
          // where the outer place is on a map, a GM goes there next to pin the new one; else to its page
          const there = isGM() ? pinMapFor(e) : null;
          if (there && await confirmDialog(`${name} is in the Encyclopedia, inside ${e.name}. Pin it on ${there.name} now?`, { ok: 'Pin it on the map', cancel: 'Not now' })) {
            location.hash = withPlace(there.href, made.id); return;
          }
          location.hash = `#/c/${S.camp.id}/encyclopedia/${made.id}`;
        } catch (err) { toast(err.message, true); }
      }, 'small', `Add a Location that is inside ${e.name}: a district of a city, a room of a dungeon, a town of a region`) : null;
      return el('section', { class: 'enc-places' },
        el('div', { class: 'row spread' }, el('h4', {}, `Inside ${e.name}`, tip('The entries this one contains, and what they contain in turn. It reads the "Contains" / "Located in" connections, so Link does the same')), add),
        kids.length ? tree(kids, 0) : el('p', { class: 'muted small' }, 'Nothing inside it yet.'));
    }
    /** On a Location's page, the days the party was there: the days whose Locations visited name it, or a place inside
     * it (Travel writes both ends of a trip there). Newest first; gone when there are none. */
    function placeVisits(e, ctx) {
      if (e.category !== 'location') return null;
      const all = [e, ...placeWithin(ctx.conns, e)];
      const box = el('section', { class: 'enc-visits', hidden: true }, el('h4', {}, 'Visits',
        tip('The days whose Locations visited name this place or a place inside it. Travel adds a trip\'s two ends there, and a GM writes the rest on the day')));
      api('encyclopedia_sources', { query: { cid: S.camp.id, names: JSON.stringify(all.flatMap(x => Nouns.namesOf(x))) } }).then(({ sources }) => {
        const linker = Nouns.linker(all, () => null), days = new Map();
        for (const s of sources) {
          if (s.kind !== 'locations') continue;
          const found = linker.mentions(Nouns.plain(s.text, s.format));
          if (!found.length) continue;
          days.set(s.abs_day, { day: s.abs_day, here: found.some(x => x.id === e.id), via: found.filter(x => x.id !== e.id) });
        }
        if (!days.size) { box.remove(); return; }
        const rows = [...days.values()].sort((a, b) => b.day - a.day);
        const date = d => E.fmtDate(cal(), d, { noWeekday: true });
        const more = rows.length > 12 ? rows.splice(12) : [];
        const line = r => el('li', { 'data-day': r.day }, el('a', { href: `#/c/${S.camp.id}/day/${r.day}` }, date(r.day)),
          r.here ? null : el('small', { class: 'muted' }, ` at ${r.via.slice(0, 3).map(x => x.name).join(', ')}`));
        const n = rows.length + more.length;
        box.append(el('p', { class: 'small muted enc-visit-sum' }, n === 1 ? `Once, on ${date(rows[0].day)}.`
          : `${n} days, from ${date((more.at(-1) || rows.at(-1)).day)} to ${date(rows[0].day)}.`),
          el('ul', { class: 'enc-where' }, rows.map(line)),
          ...(more.length ? [el('details', {}, el('summary', { class: 'small' }, `${more.length} earlier`), el('ul', { class: 'enc-where' }, more.map(line)))] : []));
        box.hidden = false;
      }).catch(() => box.remove());
      return box;
    }

    /** On a quest's page, the sessions that touch it: the ones that name it, then the ones that name an entry connected
     * to it, in a lighter hand with what led there. Gone when there are none. */
    function questSessions(e, ctx) {
      if (e.category !== 'quest') return null;
      const all = [e, ...new Map((ctx.conns.get(e.id) || []).map(c => [c.other.id, c.other])).values()];
      const box = el('section', { class: 'enc-quest-sessions', hidden: true }, el('h4', {}, 'Sessions',
        tip('Sessions that name this quest, then the ones that name something connected to it. Connect a person, place or clue to the quest and the sessions they turn up in are listed here')));
      api('encyclopedia_sources', { query: { cid: S.camp.id, names: JSON.stringify(all.flatMap(x => Nouns.namesOf(x))) } }).then(({ sources }) => {
        const linker = Nouns.linker(all, () => null), by = new Map();
        for (const s of sources) {
          if (s.kind !== 'session' && s.kind !== 'session_note') continue;
          const found = linker.mentions(Nouns.plain(s.text, s.format));
          if (!found.length) continue;
          const rec = by.get(s.id) || { s, direct: false, via: new Map() };
          for (const x of found) if (x.id === e.id) rec.direct = true; else rec.via.set(x.id, x);
          by.set(s.id, rec);
        }
        if (!by.size) { box.remove(); return; }
        const rows = [...by.values()].sort((a, b) => b.direct - a.direct);
        box.append(el('ul', { class: 'enc-where' }, rows.map(({ s, direct, via }) => el('li', { class: direct ? '' : 'implied', 'data-id': s.id },
          el('a', { href: `#/c/${S.camp.id}/sessions/${s.id}` }, s.title), ' ',
          el('small', { class: 'muted' }, direct ? 'names it' : `via ${[...via.values()].slice(0, 4).map(x => x.name).join(', ')}`)))));
        box.hidden = false;
      }).catch(() => box.remove());
      return box;
    }

    /** The entry's facts: its Category's fields that have something in them, names of other entries linked. */
    function facts(e) {
      const list = entryFields(e.category).filter(f => e.facts?.[f.key]);
      return list.length ? el('div', { class: 'kv enc-facts' }, list.map(f => el('div', {},
        el('span', { class: 'lbl' }, f.label, f.gm ? el('span', { 'data-tip': 'Only GMs can see this' }, ' 🔒') : null), el('span', {}, ...linked(e.facts[f.key]))))) : null;
    }

    // ------------------------------------------------------------ the Encyclopedia for virtual tabletops
    /** Entries as static/lore-export.js takes them: each with its connections as seen from it. */
    const loreEntries = (list, conns) => list.map(e => ({ ...e, files: e.files || [],
      fields: entryFields(e.category).filter(f => e.facts?.[f.key]).map(f => ({ label: f.label, value: e.facts[f.key], gm: f.gm })),
      links: (conns.get(e.id) || []).map(c => ({ label: c.label, to: c.other.id, note: c.r.note, is_secret: !!c.r.is_secret })) }));
    function saveFile(blob, name) {
      const a = el('a', { href: URL.createObjectURL(blob), download: name });
      document.body.append(a); a.click(); a.remove();
      // iPad Safari reads the file only once its "Download?" prompt is answered, so keep it for a minute, not a second
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    }
    /** One entry, formatted, on the clipboard: HTML for a handout, and Markdown for anything that only takes text. */
    async function copyHandout(e, ctx) {
      // a GM-only entry is copied whole for the GM; any other leaves out what players can't see
      const all = LoreExport.pick(loreEntries(ctx.entries, ctx.conns), { gmOnly: !!e.is_secret });
      const one = all.find(x => x.id === e.id);
      const names = new Map(all.map(x => [x.id, x.name]));
      const html = LoreExport.handout(one, names);
      const text = `# ${one.name}\n\n${RichText.toMarkdown(one.notes || '')}`;
      try {
        if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
        else await navigator.clipboard.writeText(text);
        toast('Copied. Paste it into a handout or a note');
      } catch { toast('This browser won\'t let the page copy', true); }
    }
    /** The Export dialog: which entries, in which format, and for a GM whether GM-only things go too. */
    function exportLore(all, conns, shown) {
      const gm = isGM();
      const fmt = el('select', { 'aria-label': 'Format' },
        el('option', { value: 'md' }, 'Markdown pages and pictures (.zip): Obsidian, wikis, Owlbear notes, anything'),
        el('option', { value: 'foundry' }, 'Foundry VTT journal and pictures (.zip)'),
        el('option', { value: 'roll20' }, 'Roll20 handouts (.txt, for the GM\'s Almanac Import Mod script)'));
      const which = el('select', { 'aria-label': 'Which entries' },
        el('option', { value: 'all' }, `Every entry (${all.length})`),
        shown.length !== all.length ? el('option', { value: 'shown' }, `The ${shown.length} the search and filters show`) : null);
      const gmOnly = gm ? el('input', { type: 'checkbox' }) : null;
      const how = el('p', { class: 'small muted' });
      const status = el('p', { class: 'small muted', 'aria-live': 'polite' });
      const drawHow = () => how.replaceChildren(...(fmt.value === 'roll20' ? [
        'Each entry becomes a Roll20 handout, linked to the others; GM-only entries and notes go where only the GM sees them. It needs the ',
        el('a', { href: 'static/vtt/roll20-almanac-import.js', target: '_blank', rel: 'noopener' }, 'GM\'s Almanac Import script'),
        ' added to the game once (Settings → Mod (API) Scripts → New Script; the game\'s creator needs Roll20 Pro). Then: make a handout named Almanac Import, paste this file\'s text into its GM Notes, save, and type !almanac import in the chat. Importing again updates the same handouts. Pictures don\'t come over.'] : [fmt.value === 'foundry'
        ? 'In Foundry: make a journal entry, right-click it and choose Import Data, then pick the .json file from the zip. Upload the zip\'s chronicle folder to Foundry\'s User Data (in the File Browser, or by copying it into the Data folder) so the pictures show. GM-only entries and notes are hidden from players there too.'
        : 'One page per entry, linked to each other, with an Encyclopedia page listing them all. Open the folder as an Obsidian vault, or paste a page into any wiki or VTT note.']));
      fmt.addEventListener('change', drawHow);
      drawHow();
      const go = el('button', { type: 'button', class: 'primary' }, 'Download');
      const cancel = el('button', { value: 'cancel' }, 'Cancel');
      const d = el('dialog', { class: 'kit-dialog', 'aria-label': 'Export the Encyclopedia' },
        el('form', { method: 'dialog' },
          el('h3', {}, '⬇ Export the Encyclopedia'),
          el('label', { class: 'row small' }, 'Format ', fmt),
          el('label', { class: 'row small' }, 'Entries ', which),
          gm ? el('label', { class: 'row small' }, gmOnly, ' Include GM-only entries, notes, paragraphs, connections and pictures') : el('p', { class: 'small muted' }, 'It holds what you can see here.'),
          how, status,
          el('div', { class: 'kit-dialog-actions' }, go, cancel)));
      d.addEventListener('close', () => d.remove());
      d.addEventListener('cancel', ev => { if (go.disabled) ev.preventDefault(); });
      go.addEventListener('click', busy(go, async () => {
        const withGm = !!gmOnly?.checked;
        const list = LoreExport.pick(loreEntries(which.value === 'shown' ? shown : all, conns), { gmOnly: withGm });
        if (!list.length) throw new Error('There are no entries to export.');
        const base = S.camp.name.replace(/[\\/:*?"<>|]+/g, '').trim() || 'Campaign';
        const date = new Date().toISOString().slice(0, 10);
        if (fmt.value === 'roll20') {   // one text file to paste into a handout: no pictures, so nothing to fetch
          saveFile(new Blob([LoreExport.roll20(list, { campaign: S.camp.name, gmOnly: withGm, date }) + '\n'], { type: 'text/plain' }), `${base} Encyclopedia for Roll20.txt`);
          d.close();
          return;
        }
        const pictures = LoreExport.plan(list);
        const out = [], folder = fmt.value === 'foundry' ? `${LoreExport.foundryFolder(S.camp.name)}/` : '';
        let done = 0;
        for (const p of pictures) {
          status.textContent = `Fetching pictures and files: ${++done} of ${pictures.length}`;
          const res = await fetch(p.file.url, { credentials: 'same-origin' });
          if (!res.ok) throw new Error(`Couldn't fetch ${p.file.name} (${res.status})`);
          out.push({ path: folder + p.path, data: new Uint8Array(await res.arrayBuffer()) });
        }
        if (fmt.value === 'foundry') out.unshift({ path: `${base} Encyclopedia (Foundry journal).json`, data: JSON.stringify(LoreExport.foundry(list, pictures, { campaign: S.camp.name, gmOnly: withGm }), null, 2) + '\n' });
        else out.unshift(...LoreExport.markdown(list, pictures, { campaign: S.camp.name, gm, gmOnly: withGm, toMarkdown: RichText.toMarkdown, date }).files.map(f => ({ path: f.path, data: f.text })));
        saveFile(new Blob([LoreExport.zip(out)], { type: 'application/zip' }), `${base} Encyclopedia${fmt.value === 'foundry' ? ' for Foundry' : ''}.zip`);
        d.close();
      }));
      document.body.append(d);
      d.showModal();
    }

    return { encLinker, linked, linkedNote, revealButtons, mentionRow, questRow, encMentions, offerNouns, sourceLabel, scanOneBtn, entryBlank, deleteEntryBtn, entryMenu, viewEncyclopedia, sourcesNaming, saveFile };
  }
  root.EncyclopediaTab = { make };
})(window);
