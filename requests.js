/* moonlit · song requests from YouTube chat and Discord (desktop app only), like the song request app:
     !sr <song or YouTube link>   request a song: your library first, otherwise YouTube
     !queue                       the next 3 requested songs
     !skip                        skip the current song (mods and the channel owner)
     !wrongsong                   take back your last request
   Requested songs play next, in the order they came in (songRequests in app.js).
   Uses app.js's helpers ($, prefs, state, byId, next, playTrack, openExternalFiles, …). */
(() => {
  const D = window.moonlitDesktop;
  if (!D || !D.chat || !D.chat.onCommand || !D.download || !D.download.request) return;
  const C = D.chat;

  const COOLDOWN = 10_000;     // between one viewer's requests
  const PER_VIEWER = 3;        // requests one viewer can have waiting
  // copyright-free channels (the song request app's list); editable in settings
  const DEFAULT_CHANNELS = [
    'UC_aEa8K-EOJ3D6gOs7HcyNg  # NoCopyrightSounds',
    'UCiJnBO_XuDsi1SSRAmt4n5g  # NCS Arcade',
    'UCJ6td3C9QlPO9O_J5dF4ZzA  # Monstercat Uncaged',
    'UCp8OOssjSjGZRVYK6zWbNLg  # Monstercat Instinct',
    'UCa_UMppcMsHIzb5LDx1u9zQ  # TheFatRat',
    'UCMg7TTDtUXq2yTu3uqqoprQ  # Epidemic Electronic',
    'UCCeNgETxEJf__ZAAOvU5ZaQ  # Elektronomia',
    'UCAA6pKrh72sARBb7JCfp8AA  # Tobu',
  ].join('\n');

  // never requestable, whoever asks (title, artist, album or channel), one per line
  const DEFAULT_BLOCKED = ['nazi', 'hitler', 'sieg heil', '1488', 'kkk', 'white power', 'swastika'].join('\n');
  const blockedWords = () => prefs.get('srBlocked', DEFAULT_BLOCKED).split('\n').map(s => s.split('#')[0].trim()).filter(Boolean);
  const blockedIn = text => { const t = ` ${norm(text)} `; return blockedWords().map(norm).filter(Boolean).find(w => t.includes(` ${w} `)); };
  // mods (and you) can skip the content rules only when this is switched on
  const modsAnySong = () => prefs.get('srModsAny', false);

  const on = () => prefs.get('srOn', true);
  const channels = () => prefs.get('srChannels', DEFAULT_CHANNELS).split('\n').map(s => s.trim()).filter(Boolean);
  const maxMinutes = () => Math.max(1, Math.min(60, Number(prefs.get('srMax', 10)) || 10));
  // the stream owner: the channel streaming, or one of your own channels listed in settings
  const ownerIds = () => prefs.get('srOwners', []).map(o => o && o.id).filter(Boolean);
  const isOwner = u => !!u.owner || ownerIds().includes(u.id);
  const ownerAny = () => prefs.get('srOwnerAny', true);
  const isMod = u => u.mod || isOwner(u);
  const songName = t => [t.artist, t.title].filter(Boolean).join(' - ') || t.title;

  const cooldowns = new Map();  // viewer → when they may request again
  const pending = [];           // requests being found / downloaded: { by, userId, query, cancelled }

  /* ───────────── finding a song in the library ───────────── */
  const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // versions of a song (instrumental, remix, slowed, …): the same rule as for YouTube searches,
  // asked for means that version, not asked for means the normal song
  const VERSIONS = /\b(instrumental|karaoke|acapella|a cappella|acoustic|remix|live|cover|slowed|reverb|sped up|speed up|nightcore|8d|extended|piano|orchestral|lofi|lo fi|bass boosted|radio edit|cut|demo)\b/g;
  const versionsIn = s => [...new Set((norm(s).match(VERSIONS) || []).map(v => v.replace('speed up', 'sped up')))].sort().join('|');

  // words people add to a request that aren't in a song's name ("Eclipse by Jim Yosef", "… (NCS Release)",
  // "ft.", "official audio"): ignored when matching, so the song in the library is still found (Dec 2026)
  const FILLER = new Set(['by', 'ft', 'feat', 'featuring', 'official', 'audio', 'video', 'music', 'lyric', 'lyrics', 'ncs', 'release',
    'mv', 'hd', 'hq', 'song', 'please', 'pls', 'plz', 'and', 'x', 'vs']);
  const wordsOf = s => norm(s).split(' ').filter(Boolean);
  const queryWords = query => wordsOf(query).filter(w => !FILLER.has(w));
  // a typed word matches a word of the song from its start ("yos" finds "Yosef", but "on" isn't found inside "money")
  const hits = (have, w) => have.some(h => h.startsWith(w));

  // how well a library song fits the request (lower is better), or null when it doesn't fit:
  // every typed word must be in the song's artist / title / album, and the version must be the asked one
  function libraryScore(t, query, words) {
    const aw = wordsOf(t.artist), tw = wordsOf(t.title), all = [...aw, ...tw, ...wordsOf(t.album)];
    if (!words.every(w => hits(all, w))) return null;
    if (versionsIn(t.title) !== versionsIn(query)) return null; // "Song" isn't "Song (Instrumental)", and the other way round
    const q = words.join(' '), title = tw.filter(w => !FILLER.has(w)).join(' ');
    if (title === q || `${aw.join(' ')} ${title}` === q || `${title} ${aw.join(' ')}` === q) return -1000; // exactly this song
    // the artist was named and this is theirs: it wins over another artist's song with the same name
    const artistNamed = aw.length > 0 && aw.filter(a => !FILLER.has(a)).every(a => words.some(w => a.startsWith(w)));
    // the song's own title words that weren't asked for (fewer = closer)
    const extra = tw.filter(w => !FILLER.has(w) && !words.some(q2 => w.startsWith(q2))).length;
    return (artistNamed ? 0 : 100) + extra * 10 + all.length / 100;
  }

  function findInLibrary(query) {
    const words = queryWords(query);
    if (norm(query).length < 3 || !words.length) return null;
    let best = null, bestScore = Infinity;
    for (const t of state.tracks) {
      const score = libraryScore(t, query, words);
      if (score !== null && score < bestScore) { best = t; bestScore = score; }
    }
    return best;
  }

  // what this person may request from YouTube. full access for the stream owner: any channel,
  // any length (blocked words still count)
  function rulesFor(user) {
    const full = ownerAny() && isOwner(user);
    return { channels: channels(), anyChannel: full || (isMod(user) && modsAnySong()) || prefs.get('srAny', false), maxSeconds: full ? 3600 : maxMinutes() * 60, blocked: blockedWords() };
  }

  // the library songs Discord suggests while someone types /sr (best fits first)
  function libraryMatches(query, n) {
    const words = queryWords(query);
    const found = [];
    for (const t of state.tracks) {
      const all = [...wordsOf(t.artist), ...wordsOf(t.title), ...wordsOf(t.album)];
      if (!words.every(w => hits(all, w))) continue;
      if (blockedIn(`${t.title} ${t.artist} ${t.album}`)) continue;
      const starts = words.length && norm(t.title).startsWith(words.join(' ')) ? 0 : 1;
      found.push({ t, score: starts * 1000 + all.length });
    }
    return found.sort((a, b) => a.score - b.score).slice(0, n).map(x => x.t);
  }
  if (D.discord && D.discord.onSuggest) {
    D.discord.onSuggest(({ req, query, user, kind }) => {
      if (!on()) return D.discord.suggestions(req, { on: false });
      const lists = playlistsOn() && mayRequestPlaylists(user);
      if (kind === 'playlist') return D.discord.suggestions(req, { on: true, library: lists ? playlistMatches(query || '', 25) : [] });
      // the value shows in Discord ("used /sr song: …"): the song's name when that finds this exact song
      const library = libraryMatches(query || '', 10).map(t => {
        const name = songName(t);
        return { name, value: name.length <= 100 && findInLibrary(name) === t ? name : `library:${t.id}` };
      });
      // playlists whose name matches what's typed come first
      const pls = lists && (query || '').trim().length >= 2 ? playlistMatches(query, 3) : [];
      D.discord.suggestions(req, { on: true, library: [...pls, ...library].slice(0, 10), rules: rulesFor(user) });
    });
  }

  /* ───────────── commands ───────────── */
  async function request(user, query, say) {
    if (!query) return say(`${user.name}, type !sr and a song name or a YouTube link.`);
    if (blockedIn(query)) return say(`${user.name}, that song can't be requested.`);
    const mod = isMod(user);
    const until = cooldowns.get(user.id) || 0;
    if (!mod && Date.now() < until) {
      return say(`${user.name}, you're on cooldown. Please wait ${Math.ceil((until - Date.now()) / 1000)} seconds before requesting another song.`);
    }
    const waiting = songRequests.filter(r => r.userId === user.id).length + pending.filter(p => p.userId === user.id && !p.cancelled).length;
    if (!mod && waiting >= PER_VIEWER) return say(`${user.name}, you already have ${PER_VIEWER} songs waiting. Wait for one to play first.`);
    if (!mod) cooldowns.set(user.id, Date.now() + COOLDOWN);

    // a whole playlist: a YouTube playlist link, one of moonlit's playlists by its exact name,
    // or one picked from Discord's suggestions
    if (isPlaylistLink(query) || /^playlist:/.test(query) || (exactPlaylist(query) && !exactSong(query))) {
      if (!mod) cooldowns.delete(user.id);
      return requestPlaylist(user, query, say);
    }
    const link = /https?:\/\/|(^|\s)(www\.)?(youtube\.com|youtu\.be)\//i.test(query);
    // a library song picked from Discord's suggestions
    const picked = /^library:(.+)$/.exec(query);
    if (picked && !byId(picked[1])) { cooldowns.delete(user.id); return say(`${user.name}, that song isn't in the library anymore.`); }
    let track = picked ? byId(picked[1]) : link ? null : findInLibrary(query);
    // library songs follow the blocked words too
    if (track && blockedIn(`${track.title} ${track.artist} ${track.album}`)) { cooldowns.delete(user.id); return say(`${user.name}, that song can't be requested.`); }
    if (!track) {
      const job = { by: user.name, userId: user.id, query, cancelled: false, at: Date.now() };
      pending.push(job);
      render();
      const got = await fromYouTube(query, rulesFor(user), job);
      pending.splice(pending.indexOf(job), 1);
      render();
      if (got.error) {
        cooldowns.delete(user.id); // a request that didn't work doesn't count
        return say(`${user.name}, ${got.error}`);
      }
      track = got.track;
      if (job.cancelled) { // taken back (!wrongsong) while it downloaded
        dropIfTemporary(track.id);
        if (say.always) say(`${user.name}, that request was taken back.`);
        return;
      }
    }
    // not added: no cooldown for that
    if (track.id === state.currentId && !audio.paused) { cooldowns.delete(user.id); return say(`${user.name}, ${songName(track)} is playing right now.`); }
    if (songRequests.some(r => r.id === track.id)) { cooldowns.delete(user.id); return say(`${user.name}, ${songName(track)} is already in the queue.`); }
    songRequests.push({ id: track.id, by: user.name, userId: user.id, at: Date.now() });
    requestsChanged();
    say(`${user.name}, ${songName(track)} has been added to the queue (#${songRequests.length}).`);
  }

  // downloads a song for a request and adds it to the library: { track } or { error }
  async function fromYouTube(query, rules) {
    const result = await D.download.request(query, rules).catch(err => ({ ok: false, reason: 'error', error: err.message }));
    if (!result.ok) return { error: why(result) };
    const had = new Set(state.tracks.map(t => t.id));
    await openExternalFiles([result.file], { play: false, quiet: true });
    // found by its file: other imports can run at the same time (e.g. a big playlist downloading)
    const fileName = result.file.split(/[\\/]/).pop();
    const matches = state.tracks.filter(t => t.file && t.file.name === fileName);
    const track = matches.find(t => !had.has(t.id)) || matches[matches.length - 1];
    if (!track) return { error: 'something went wrong adding that song.' };
    // downloaded just for this request: deleted again once it has played (your own songs never are)
    if (!had.has(track.id) && cleanupOn()) markTemporary(track.id, result.file);
    return { track };
  }

  function why(r) {
    const max = maxMinutes();
    switch (r.reason) {
      case 'not-allowed': return 'you can only request copyright-free songs (like NCS or Monstercat).';
      case 'blocked': return "that song can't be requested.";
      case 'too-long': return `that song is too long (${max} minutes at most).`;
      case 'live': return "live streams can't be requested.";
      case 'link': return 'only YouTube links work.';
      case 'not-found': case 'empty': return "I couldn't find that song.";
      default: return "I couldn't get that song right now. Try another one.";
    }
  }

  /* ───────────── playlists: moonlit's own, and YouTube playlist links ─────────────
     A playlist request queues its songs in the playlist's order (songs already playing or
     waiting are skipped, blocked words still count). By default only mods and you can request
     a whole playlist. !wrongsong takes back the whole playlist. */
  const playlistsOn = () => prefs.get('srPlaylists', true);
  const viewersPlaylists = () => prefs.get('srPlaylistsAll', false);
  const playlistMax = () => Math.max(1, Math.min(50, Number(prefs.get('srPlMax', 20)) || 20));
  const isPlaylistLink = q => /^(https?:\/\/)?(www\.|m\.|music\.)?youtube\.com\/(playlist|watch)\?/i.test(q.trim()) && /[?&]list=[\w-]{10,}/.test(q) && !/[?&]v=/.test(q);
  // playlists with songs in the library, and the songs in them that can be requested
  const playable = pl => pl.ids.map(byId).filter(t => t && !blockedIn(`${t.title} ${t.artist} ${t.album}`));
  const requestable = () => (typeof playlists !== 'undefined' ? playlists : []).filter(pl => playable(pl).length);
  const exactPlaylist = q => requestable().find(pl => norm(pl.name) === norm(q)) || null;
  const exactSong = q => state.tracks.some(t => norm(t.title) === norm(q) || norm(`${t.artist} ${t.title}`) === norm(q));
  function findPlaylist(q) {
    const id = /^playlist:(.+)$/.exec(q);
    if (id) return requestable().find(pl => pl.id === id[1]) || null;
    const exact = exactPlaylist(q);
    if (exact) return exact;
    const words = norm(q).split(' ').filter(Boolean);
    return requestable().filter(pl => words.length && words.every(w => norm(pl.name).includes(w)))
      .sort((a, b) => a.name.length - b.name.length)[0] || null;
  }
  const mayRequestPlaylists = user => isMod(user) || viewersPlaylists();

  let batches = 0;
  async function requestPlaylist(user, query, say) {
    if (!playlistsOn()) return say(`${user.name}, playlist requests are off right now.`);
    if (!query) return say(`${user.name}, type !playlist and a playlist's name (!playlists lists them) or a YouTube playlist link.`);
    if (!mayRequestPlaylists(user)) return say(`${user.name}, only mods can request whole playlists. Request one song with !sr.`);
    // viewers (when they may request playlists): the same cooldown as !sr, and one playlist at a time,
    // so one person can't fill the whole queue. Mods and you have no limits.
    const mod = isMod(user);
    if (!mod) {
      const until = cooldowns.get(user.id) || 0;
      if (Date.now() < until) return say(`${user.name}, you're on cooldown. Please wait ${Math.ceil((until - Date.now()) / 1000)} seconds before requesting again.`);
      const busy = songRequests.some(r => r.userId === user.id && r.batch) || pending.some(p => p.userId === user.id && p.batch && !p.cancelled);
      if (busy) return say(`${user.name}, your playlist request is still in the queue. Wait for it to finish first.`);
      cooldowns.set(user.id, Date.now() + COOLDOWN);
    }
    // a request that didn't work doesn't count
    const failed = text => { if (!mod) cooldowns.delete(user.id); return say(text); };
    const batch = ++batches, max = playlistMax();
    const queued = id => id === state.currentId || songRequests.some(r => r.id === id);
    const add = t => { songRequests.push({ id: t.id, by: user.name, userId: user.id, at: Date.now(), batch }); };

    if (!isPlaylistLink(query)) {
      const pl = findPlaylist(query);
      if (!pl) return failed(`${user.name}, there's no playlist called "${query}". !playlists lists them.`);
      const from = songRequests.length + 1;
      const songs = playable(pl).filter(t => !queued(t.id)).slice(0, max);
      if (!songs.length) return failed(`${user.name}, every song from ${pl.name} is already playing or in the queue.`);
      songs.forEach(add);
      requestsChanged();
      return say(`${user.name}, ${songs.length} song${songs.length === 1 ? '' : 's'} from ${pl.name} ${songs.length === 1 ? 'has' : 'have'} been added to the queue (#${from}${songs.length > 1 ? `–${songRequests.length}` : ''}).`);
    }

    // a YouTube playlist: each song is downloaded and checked like an !sr link, one at a time
    const rules = rulesFor(user);
    const job = { by: user.name, userId: user.id, query: 'a YouTube playlist', cancelled: false, at: Date.now(), batch };
    pending.push(job);
    render();
    const list = await D.download.playlist(query, rules, max).catch(err => ({ ok: false, reason: 'error', error: err.message }));
    if (!list.ok || !list.songs.length) {
      pending.splice(pending.indexOf(job), 1);
      render();
      if (!list.ok) return failed(`${user.name}, ${list.reason === 'link' ? "that isn't a YouTube playlist link." : "I couldn't read that playlist right now."}`);
      return failed(`${user.name}, none of the songs in that playlist can be requested${list.total ? '' : ' (it looks empty or private)'}.`);
    }
    const title = list.title || 'that playlist';
    say(`${user.name}, getting ${list.songs.length} song${list.songs.length === 1 ? '' : 's'} from ${title} ready…`);
    let added = 0;
    for (const [i, s] of list.songs.entries()) {
      if (job.cancelled) break;
      job.query = `${title} (${i + 1}/${list.songs.length})`;
      render();
      const got = await fromYouTube(`https://www.youtube.com/watch?v=${s.id}`, rules);
      if (got.error) continue;
      if (job.cancelled) { dropIfTemporary(got.track.id); break; }
      if (queued(got.track.id)) continue;
      add(got.track);
      added++;
      requestsChanged();
    }
    pending.splice(pending.indexOf(job), 1);
    render();
    if (job.cancelled) return;
    say(added ? `${user.name}, ${added} song${added === 1 ? '' : 's'} from ${title} ${added === 1 ? 'has' : 'have'} been added to the queue.` : `${user.name}, I couldn't get any songs from ${title}.`);
  }

  function listPlaylists(say) {
    if (!playlistsOn()) return say('playlist requests are off right now.');
    const list = requestable();
    if (!list.length) return say('There are no playlists to request yet.');
    const names = list.map(pl => `${pl.name} (${playable(pl).length})`).join(', ');
    say(`Playlists: ${names}. Request one with !playlist and its name.`);
  }

  // the playlists Discord suggests while someone types /playlist (or /sr)
  function playlistMatches(query, n) {
    const words = norm(query).split(' ').filter(Boolean);
    return requestable().filter(pl => words.every(w => norm(pl.name).includes(w))).slice(0, n).map(pl => {
      const unique = requestable().filter(x => norm(x.name) === norm(pl.name)).length === 1;
      return { name: `${pl.name} (${playable(pl).length} songs)`, value: unique && pl.name.length <= 100 ? pl.name : `playlist:${pl.id}`, playlist: true };
    });
  }

  function queue(say) {
    if (!songRequests.length) return say('There are no songs in the queue.');
    const next3 = songRequests.slice(0, 3).map((r, i) => `${i + 1}. ${songName(byId(r.id) || { title: '?' })}`).join(', ');
    const more = songRequests.length > 3 ? ` (+${songRequests.length - 3} more)` : '';
    say(`Next ${Math.min(3, songRequests.length)} song${songRequests.length === 1 ? '' : 's'} in the queue: ${next3}${more}`);
  }

  function skip(user, say) {
    if (!isMod(user)) return say(`${user.name}, only mods can skip songs.`);
    const t = byId(state.currentId);
    if (!t) { if (say.always) say('nothing is playing right now.'); return; }
    say(`${user.name} skipped ${songName(t)}.`);
    next();
  }

  function wrongSong(user, say) {
    // the newest request from this viewer: still downloading, or already in the queue
    const p = [...pending].reverse().find(x => x.userId === user.id && !x.cancelled);
    const q = [...songRequests].reverse().find(r => r.userId === user.id);
    if (p && (!q || p.at > q.at)) {
      p.cancelled = true;
      if (p.batch) { // a YouTube playlist still downloading: the songs already queued go too
        songRequests.filter(r => r.batch === p.batch).forEach(r => { songRequests.splice(songRequests.indexOf(r), 1); dropIfTemporary(r.id); });
        requestsChanged();
      }
      render();
      cooldowns.delete(user.id);
      return say(`${user.name}, your request for "${p.query}" was removed.`);
    }
    if (!q) return say(`${user.name}, you don't have a song in the queue.`);
    if (q.batch) { // a whole playlist goes back
      const gone = songRequests.filter(r => r.batch === q.batch);
      gone.forEach(r => { songRequests.splice(songRequests.indexOf(r), 1); dropIfTemporary(r.id); });
      pending.filter(p => p.batch === q.batch).forEach(p => { p.cancelled = true; });
      requestsChanged();
      return say(`${user.name}, the ${gone.length} songs from your playlist request were removed from the queue.`);
    }
    const name = songName(byId(q.id) || { title: 'your song' });
    songRequests.splice(songRequests.indexOf(q), 1);
    dropIfTemporary(q.id);
    requestsChanged();
    cooldowns.delete(user.id);
    say(`${user.name}, ${name} was removed from the queue.`);
  }

  C.onCommand(({ cmd, args, user, to }) => {
    if (!['sr', 'playlist', 'playlists', 'queue', 'skip', 'wrongsong'].includes(cmd)) return;
    // answers go back where the command came from: YouTube chat, or the Discord command
    // a Discord command always gets an answer (it shows "thinking…" until it does), and there
    // the commands are slash commands: "type !sr …" reads "type /sr …"
    const discord = !!(to && to.discord);
    const say = text => C.say(discord ? text.replace(/(^|[\s(])!(sr|playlists|playlist|queue|skip|wrongsong)\b/g, '$1/$2') : text, to);
    say.always = discord;
    if (!on()) { if (say.always) say('song requests are off right now.'); return; }
    if (cmd === 'sr') request(user, args, say);
    else if (cmd === 'playlist') requestPlaylist(user, args, say);
    else if (cmd === 'playlists') listPlaylists(say);
    else if (cmd === 'queue') queue(say);
    else if (cmd === 'skip') skip(user, say);
    else if (cmd === 'wrongsong') wrongSong(user, say);
  });

  /* ───────────── requested downloads are temporary ─────────────
     A song downloaded for a request is deleted (from the library and the PC) once it has
     played and moonlit has moved on, or when the request is taken back before it plays.
     Remembered across restarts, so leftovers are cleaned up next time. */
  const cleanupOn = () => prefs.get('srCleanup', true);
  const temporary = new Map(prefs.get('srTemp', []).map(x => [x.id, x.file])); // song id → file
  const played = new Set();
  const saveTemporary = () => prefs.set('srTemp', [...temporary].map(([id, file]) => ({ id, file })));
  function markTemporary(id, file) { temporary.set(id, file); saveTemporary(); }
  function forget(id) {
    const file = temporary.get(id);
    temporary.delete(id);
    played.delete(id);
    saveTemporary();
    state.history = state.history.filter(x => x !== id); // ⏮ won't try to go back to it
    if (byId(id)) removeTrack(id, { ask: false });
    if (file) D.download.forgetRequest(file).catch(() => {});
  }
  // gone unless it's playing now or still waiting in the request list
  const inUse = id => id === state.currentId || songRequests.some(r => r.id === id);
  function dropIfTemporary(id) { if (temporary.has(id) && !inUse(id)) forget(id); }
  audio.addEventListener('playing', () => { if (temporary.has(state.currentId)) played.add(state.currentId); });
  // a new song is loading: requested downloads that have had their turn can go
  audio.addEventListener('loadstart', () => {
    for (const id of [...played]) if (!inUse(id)) forget(id);
  });
  // leftovers from last time (moonlit closed before they played), once the library has loaded
  setTimeout(() => {
    for (const id of [...temporary.keys()]) {
      if (id === state.currentId) played.add(id); // it goes after this play
      else if (!songRequests.some(r => r.id === id)) forget(id);
    }
  }, 5000);

  /* ───────────── the list in the library ───────────── */
  const box = $('#requests'), list = $('#reqList');
  function render() {
    const items = pending.filter(p => !p.cancelled);
    box.hidden = !songRequests.length && !items.length;
    $('#reqCount').textContent = songRequests.length ? `${songRequests.length} waiting` : '';
    list.replaceChildren();
    songRequests.forEach((r, i) => {
      const t = byId(r.id);
      if (!t) return;
      const li = document.createElement('li');
      li.className = 'req';
      li.innerHTML = `<span class="req-text"><span class="req-title"></span><span class="req-by"></span></span>
        <button class="icon-btn" data-act="play" aria-label="play now"><svg><use href="#i-play"/></svg></button>
        <button class="icon-btn" data-act="remove" aria-label="remove request"><svg><use href="#i-x"/></svg></button>`;
      li.querySelector('.req-title').textContent = `${i + 1}. ${songName(t)}`;
      li.querySelector('.req-by').textContent = `requested by ${r.by}`;
      li.querySelector('[data-act="play"]').onclick = () => { songRequests.splice(songRequests.indexOf(r), 1); requestsChanged(); playRequest(r.id); };
      li.querySelector('[data-act="remove"]').onclick = () => { songRequests.splice(songRequests.indexOf(r), 1); requestsChanged(); dropIfTemporary(r.id); };
      list.append(li);
    });
    for (const p of items) {
      const li = document.createElement('li');
      li.className = 'req pending';
      li.innerHTML = '<span class="req-text"><span class="req-title"></span><span class="req-by"></span></span>';
      li.querySelector('.req-title').textContent = `getting "${p.query}" ready…`;
      li.querySelector('.req-by').textContent = `requested by ${p.by}`;
      list.append(li);
    }
  }
  document.addEventListener('moonlit:requests', render);

  /* ───────────── settings ───────────── */
  $('#srBox').hidden = false;
  // songs downloaded for requests by older versions (before 1.6.6 they weren't deleted after playing)
  async function oldRequestSongs() {
    const files = await D.download.requestFiles().catch(() => []);
    const byName = new Map(files.map(f => [f.split(/[\\/]/).pop(), f]));
    return state.tracks
      .filter(t => t.file && byName.has(t.file.name) && !temporary.has(t.id) && !inUse(t.id))
      .map(t => ({ id: t.id, file: byName.get(t.file.name) }));
  }
  async function showOldRequests() {
    const old = await oldRequestSongs();
    $('#srOldBtn').hidden = !old.length;
    $('#srOldBtn').textContent = `remove ${old.length} song${old.length === 1 ? '' : 's'} downloaded for past requests`;
  }
  $('#srOldBtn').onclick = async () => {
    const old = await oldRequestSongs();
    if (!old.length || !confirm(`remove ${old.length} song${old.length === 1 ? '' : 's'} that moonlit downloaded for viewers' requests?\n\nthey're deleted from moonlit and from the download folder. songs you added yourself aren't touched.`)) return;
    for (const o of old) { state.history = state.history.filter(x => x !== o.id); removeTrack(o.id, { ask: false }); D.download.forgetRequest(o.file).catch(() => {}); }
    toast(`removed ${old.length} requested song${old.length === 1 ? '' : 's'} ✦`);
    showOldRequests();
  };
  $('#settingsBtn').addEventListener('click', () => setTimeout(showOldRequests, 100));

  const srOn = $('#srOn'), srAny = $('#srAny'), srChannels = $('#srChannels'), srMax = $('#srMax'), srCleanup = $('#srCleanup');
  srCleanup.checked = cleanupOn();
  const srModsAny = $('#srModsAny'), srBlocked = $('#srBlocked');

  // stream owner full access, and your own channels (turned into channel IDs, which chat sends)
  const srOwnerAny = $('#srOwnerAny'), ownerBoxes = [$('#srOwner1'), $('#srOwner2')];
  srOwnerAny.checked = ownerAny();
  $('#srOwnerField').hidden = !srOwnerAny.checked;
  srOwnerAny.onchange = () => { prefs.set('srOwnerAny', srOwnerAny.checked); $('#srOwnerField').hidden = !srOwnerAny.checked; };
  const ownerText = o => (o ? `${o.id}${o.name ? `  # ${o.name}` : ''}` : '');
  const showOwners = () => {
    const list = prefs.get('srOwners', []);
    ownerBoxes.forEach((b, i) => { b.value = ownerText(list[i]); });
    const names = list.filter(Boolean).map(o => o.name || o.id);
    $('#srOwnerSaved').textContent = names.length ? `full access: ${names.join(' and ')} ✓` : '';
    $('#srOwnerSaved').classList.toggle('ok', names.length > 0);
  };
  showOwners();
  let savingOwners = false;
  $('#srOwnerSave').onclick = async () => {
    if (savingOwners) return;
    savingOwners = true;
    $('#srOwnerSaved').textContent = 'looking up your channels…';
    try {
      const list = [], failed = [];
      for (const box of ownerBoxes) {
        const text = box.value.trim();
        if (!text) { list.push(null); continue; }
        const r = await C.resolveChannel(text).catch(() => null);
        if (r && r.ok) list.push({ id: r.id, name: r.name });
        else { list.push(prefs.get('srOwners', [])[ownerBoxes.indexOf(box)] || null); failed.push(text); }
      }
      prefs.set('srOwners', list);
      showOwners();
      if (failed.length) toast(`couldn't find ${failed.join(' or ')}. check the link`, 5000);
      else toast(list.some(Boolean) ? 'your channels are saved ✓ they have full access' : 'your channels are cleared');
    } finally { savingOwners = false; }
  };
  srModsAny.checked = modsAnySong();
  srModsAny.onchange = () => prefs.set('srModsAny', srModsAny.checked);
  srBlocked.value = prefs.get('srBlocked', DEFAULT_BLOCKED);
  // both lists save as you type; the button is there to save on purpose (and see it worked)
  const lines = box => box.value.split('\n').map(l => l.split('#')[0].trim()).filter(Boolean).length;
  const savedNote = (box, note, word) => {
    const n = lines(box);
    note.textContent = `saved ✓ · ${n} ${word}${n === 1 ? '' : 's'}`;
    note.classList.add('ok');
  };
  const saveBlocked = () => { prefs.set('srBlocked', srBlocked.value); savedNote(srBlocked, $('#srBlockedSaved'), 'word'); };
  srBlocked.oninput = saveBlocked;
  $('#srBlockedSave').onclick = () => { saveBlocked(); toast('blocked words saved ✓'); };
  srCleanup.onchange = () => prefs.set('srCleanup', srCleanup.checked);
  srOn.checked = on();
  srAny.checked = prefs.get('srAny', false);
  srChannels.value = prefs.get('srChannels', DEFAULT_CHANNELS);
  srMax.value = maxMinutes();
  $('#srChannelsField').hidden = srAny.checked;
  srOn.onchange = () => prefs.set('srOn', srOn.checked);
  srAny.onchange = () => { prefs.set('srAny', srAny.checked); $('#srChannelsField').hidden = srAny.checked; };
  // saved as you type (an empty box counts as the original list, so requests never lose their rules)
  const saveChannels = () => { prefs.set('srChannels', srChannels.value.trim() || DEFAULT_CHANNELS); savedNote(srChannels, $('#srChannelsSaved'), 'channel'); };
  srChannels.oninput = saveChannels;
  srChannels.onchange = () => { if (!srChannels.value.trim()) { srChannels.value = DEFAULT_CHANNELS; saveChannels(); } };
  // links and @handles in the list → "UC… # name" (an ID always matches; links never did)
  const needsLookup = line => /youtube\.com|youtu\.be|^\s*@/i.test(line.split('#')[0]);
  const idLine = r => `${r.id}${r.name ? `  # ${r.name}` : ''}`;
  const listHas = id => srChannels.value.split('\n').some(l => l.split('#')[0].trim() === id);
  let converting = false;
  async function convertLinks() {
    const rows = srChannels.value.split('\n');
    const todo = rows.map((l, i) => i).filter(i => needsLookup(rows[i]));
    if (!todo.length || !C.resolveChannel) return { done: 0, failed: [] };
    $('#srChannelsSaved').textContent = `looking up ${todo.length} channel${todo.length === 1 ? '' : 's'}…`;
    const failed = [];
    let done = 0;
    const seen = new Set(rows.filter((l, i) => !todo.includes(i)).map(l => l.split('#')[0].trim()));
    for (const i of todo) {
      const r = await C.resolveChannel(rows[i]).catch(() => null);
      if (r && r.ok) { rows[i] = seen.has(r.id) ? null : idLine(r); seen.add(r.id); done++; }
      else failed.push(rows[i].split('#')[0].trim());
    }
    srChannels.value = rows.filter(l => l !== null).join('\n');
    return { done, failed };
  }
  $('#srChannelsSave').onclick = async () => {
    if (converting) return;
    if (!srChannels.value.trim()) srChannels.value = DEFAULT_CHANNELS;
    converting = true;
    try {
      const { done, failed } = await convertLinks();
      saveChannels();
      const n = lines(srChannels);
      if (failed.length) toast(`saved, but couldn't find ${failed.length === 1 ? `this channel: ${failed[0]}` : `${failed.length} channels`}. check the link`, 6000);
      else toast(`channel list saved ✓ (${n} channel${n === 1 ? '' : 's'}${done ? `, ${done === 1 ? '1 link turned into a channel ID' : `${done} links turned into channel IDs`}` : ''})`, 4000);
    } finally { converting = false; }
  };

  // the "add a channel" box: paste a link, get "UC… # name" added to the list
  const addBox = $('#srChannelAdd'), addBtn = $('#srChannelAddBtn');
  async function addChannel() {
    const text = addBox.value.trim();
    if (!text || addBtn.disabled) return;
    addBtn.disabled = true;
    addBtn.textContent = 'looking it up…';
    try {
      const r = await C.resolveChannel(text).catch(err => ({ ok: false, error: err.message }));
      if (!r || !r.ok) { toast((r && r.error) || "couldn't find that channel", 5000); return; }
      if (listHas(r.id)) { toast(`${r.name || r.id} is already on the list ✓`); addBox.value = ''; return; }
      srChannels.value = `${srChannels.value.replace(/\s+$/, '')}\n${idLine(r)}`.replace(/^\n/, '');
      saveChannels();
      addBox.value = '';
      toast(`added ${r.name || 'the channel'} (${r.id}) ✓`, 4000);
    } finally {
      addBtn.disabled = false;
      addBtn.textContent = 'add channel';
    }
  }
  addBtn.onclick = addChannel;
  addBox.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addChannel(); } };
  savedNote(srChannels, $('#srChannelsSaved'), 'channel');
  savedNote(srBlocked, $('#srBlockedSaved'), 'word');
  // playlist requests
  const srPl = $('#srPlaylists'), srPlAll = $('#srPlaylistsAll'), srPlMax = $('#srPlMax');
  srPl.checked = playlistsOn();
  srPlAll.checked = viewersPlaylists();
  srPlMax.value = playlistMax();
  $('#srPlField').hidden = !srPl.checked;
  srPl.onchange = () => { prefs.set('srPlaylists', srPl.checked); $('#srPlField').hidden = !srPl.checked; };
  srPlAll.onchange = () => prefs.set('srPlaylistsAll', srPlAll.checked);
  srPlMax.onchange = () => { prefs.set('srPlMax', Math.max(1, Math.min(50, Math.round(Number(srPlMax.value) || 20)))); srPlMax.value = playlistMax(); };
  srMax.oninput = () => { const n = Math.round(Number(srMax.value)); if (n >= 1 && n <= 60) prefs.set('srMax', n); };
  srMax.onchange = () => { prefs.set('srMax', Math.max(1, Math.min(60, Math.round(Number(srMax.value) || 10)))); srMax.value = maxMinutes(); };
})();
