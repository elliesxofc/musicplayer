//! !nowplaying and song requests in your Discord server, as slash commands: /nowplaying, /sr,
//! /queue, /skip, /wrongsong, /uptime and /aboutme (the same as !… in the YouTube chat),
//! answered by your own bot. You make the bot once in Discord's developer portal, paste its
//! token here, and add it to your server. moonlit connects to Discord's gateway (the live
//! connection every bot uses), adds the commands to each server the bot is in, and answers them.
//! Mods: the server's owner and anyone whose roles can manage messages (or the server).

use crate::{chat, config, emit, overlay, secrets};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

// only "guilds": slash commands reach the bot without reading anyone's messages
const INTENTS: u64 = 1 << 0;
// what the bot needs in a channel: view channels, send messages
pub const INVITE_PERMISSIONS: u64 = 1024 | 2048;
const ADMINISTRATOR: u64 = 1 << 3;
const MANAGE_GUILD: u64 = 1 << 5;
const MANAGE_MESSAGES: u64 = 1 << 13;
const MODERATE_MEMBERS: u64 = 1 << 40;

fn api() -> String {
    #[cfg(debug_assertions)]
    if let Ok(u) = std::env::var("MOONLIT_DISCORD_API") { return u; }
    "https://discord.com/api/v10".into()
}
fn gateway() -> String {
    #[cfg(debug_assertions)]
    if let Ok(u) = std::env::var("MOONLIT_DISCORD_GATEWAY") { return u; }
    "wss://gateway.discord.gg/?v=10&encoding=json".into()
}

#[derive(Default, Clone)]
struct Guild { owner: String }

struct Bot {
    run: AtomicU64,
    status: Mutex<Value>,
    token: Mutex<String>,
    me: Mutex<(String, String)>, // the bot's app id (for the invite link and answers) and name
    guilds: Mutex<HashMap<String, Guild>>,
    answered: Mutex<HashSet<String>>, // commands that already have their first answer
    app_owner: Mutex<String>, // who made the bot (you): the stream owner, wherever a command comes from
    everywhere: Mutex<bool>,  // the commands can be added to an account (Discord's "User Install")
    asking: Mutex<HashMap<String, tokio::sync::oneshot::Sender<Value>>>, // suggestions the page is finding
}

fn bot() -> &'static Bot {
    static B: OnceLock<Bot> = OnceLock::new();
    B.get_or_init(|| Bot {
        run: AtomicU64::new(0),
        status: Mutex::new(json!({ "text": "off", "kind": "off" })),
        token: Mutex::new(String::new()),
        me: Mutex::new((String::new(), String::new())),
        guilds: Mutex::new(HashMap::new()),
        answered: Mutex::new(HashSet::new()),
        app_owner: Mutex::new(String::new()),
        everywhere: Mutex::new(false),
        asking: Mutex::new(HashMap::new()),
    })
}
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

fn set_status(text: &str, kind: &str) {
    let s = json!({ "text": text, "kind": kind });
    *lock(&bot().status) = s.clone();
    emit("discord:status", s);
}
fn current(me: u64) -> bool { bot().run.load(Ordering::SeqCst) == me }

/* ───────────── what the user typed ───────────── */
/// A channel's ID from what was pasted: the ID itself, its link (…/channels/server/channel) or <#id>.
pub fn parse_channel(input: &str) -> Option<String> {
    let t = input.trim().trim_start_matches("<#").trim_end_matches('>').trim_end_matches('/');
    let last = t.rsplit('/').next().unwrap_or("");
    let ok = (15..=22).contains(&last.len()) && last.chars().all(|c| c.is_ascii_digit());
    ok.then(|| last.to_string())
}

/// The token as Discord shows it (people sometimes copy "Bot " in front, or quotes around it).
pub fn clean_token(input: &str) -> String {
    let t = input.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    let t = t.strip_prefix("Bot ").or_else(|| t.strip_prefix("bot ")).unwrap_or(t);
    t.trim().to_string()
}

fn is_mod(perms: u64) -> bool {
    perms & (ADMINISTRATOR | MANAGE_GUILD | MANAGE_MESSAGES | MODERATE_MEMBERS) != 0
}

/// the slash commands, as Discord lists them when you type "/"
fn commands(everywhere: bool) -> Value {
    // where they work: servers with the bot, DMs with it, and (added to an account) anywhere else
    let (installs, places) = if everywhere { (json!([0, 1]), json!([0, 1, 2])) } else { (json!([0]), json!([0, 1])) };
    let plain = |name: &str, description: &str| json!({ "name": name, "description": description, "type": 1 });
    let mut list = json!([
        plain("nowplaying", "the song that's playing right now"),
        { "name": "sr", "type": 1, "description": "request a song: from the library, or YouTube",
          "options": [{ "type": 3, "name": "song", "description": "a song name or a YouTube link (pick one from the list, or type your own)", "required": true, "max_length": 300, "autocomplete": true }] },
        { "name": "playlist", "type": 1, "description": "request a whole playlist: one of moonlit's playlists, or a YouTube playlist link",
          "options": [{ "type": 3, "name": "playlist", "description": "a playlist's name (pick one from the list) or a YouTube playlist link", "required": true, "max_length": 300, "autocomplete": true }] },
        plain("playlists", "the playlists you can request"),
        plain("queue", "the next requested songs"),
        plain("skip", "skip the song that's playing (mods)"),
        plain("wrongsong", "take back your last request"),
        plain("uptime", "how long the stream has been live"),
        plain("aboutme", "where the music comes from"),
    ]);
    for c in list.as_array_mut().into_iter().flatten() {
        c["integration_types"] = installs.clone();
        c["contexts"] = places.clone();
    }
    list
}

/* ───────────── settings ───────────── */
fn settings() -> (bool, String, String) {
    let c = config::get("discord");
    let enabled = c.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    let channel = c.get("channel").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let token = secrets::unseal(c.get("token").unwrap_or(&Value::Null));
    (enabled, token, channel)
}

/// 2.7.0: "answer through the FYSC bot". The FYSC bot is the same Discord bot: it stays connected, adds moonlit's
/// commands to its own list, and passes their events to moonlit (POST /discord/event on the overlay server, see
/// bridge_event). moonlit then doesn't connect to Discord itself, so the two never replace each other's commands.
/// Answers still come from here, through the interaction's own reply link (no bot login needed for that).
fn bridged() -> bool {
    config::get("discord").get("bridge").and_then(|v| v.as_bool()).unwrap_or(false)
}

pub fn start_saved() {
    let (enabled, token, _) = settings();
    let me = bot().run.fetch_add(1, Ordering::SeqCst) + 1;
    lock(&bot().guilds).clear();
    if !enabled { return set_status("off", "off"); }
    if bridged() {
        *lock(&bot().token) = token;
        return set_status("waiting for the FYSC bot to pass on Discord commands", "wait");
    }
    if token.is_empty() { return set_status("paste your bot's token", "warn"); }
    *lock(&bot().token) = token;
    set_status("connecting to Discord…", "wait");
    tauri::async_runtime::spawn(async move { keep_connected(me).await });
}

enum After { Retry, Stop }

async fn keep_connected(me: u64) {
    let mut wait = 5u64;
    loop {
        if !current(me) { return; }
        set_status("connecting to Discord…", "wait");
        let started = std::time::Instant::now();
        let after = connect(me).await;
        if !current(me) { return; }
        lock(&bot().guilds).clear();
        if let After::Stop = after { return; }
        // a connection that lasted a while starts over from a short wait
        if started.elapsed() > Duration::from_secs(120) { wait = 5; }
        tokio::time::sleep(Duration::from_secs(wait)).await;
        wait = (wait * 2).min(60);
    }
}

fn guild_count_status() {
    let n = lock(&bot().guilds).len();
    let name = lock(&bot().me).1.clone();
    let who = if name.is_empty() { "the bot".to_string() } else { name };
    if n == 0 {
        set_status(&format!("{} is online, but not in a server yet: add it to your server", who), "wait");
    } else {
        let (_, _, channel) = settings();
        let wher = if channel.is_empty() { format!("{} server{}", n, if n == 1 { "" } else { "s" }) } else { "your channel".to_string() };
        let how = if bridged() { " (through the FYSC bot)" } else { "" };
        set_status(&format!("{} is answering commands in {}{} ✓", who, wher, how), "on");
    }
}

/// An event the FYSC bot passed on (see bridged): { t: READY | GUILD_CREATE | GUILD_UPDATE | GUILD_DELETE |
/// INTERACTION_CREATE, d: Discord's own data }. READY's d: { application: { id, owner_id, everywhere }, user: { username } }.
/// false = moonlit isn't set to answer through the bot (the bot then says so itself).
pub fn bridge_event(v: Value) -> bool {
    let (enabled, _, _) = settings();
    if !enabled || !bridged() { return false; }
    let kind = v["t"].as_str().unwrap_or("").to_string();
    let d = v["d"].clone();
    match kind.as_str() {
        "READY" => {
            let id = d["application"]["id"].as_str().unwrap_or("").to_string();
            let name = d["user"]["username"].as_str().unwrap_or("").to_string();
            if !id.is_empty() { *lock(&bot().me) = (id, name); }
            if let Some(o) = d["application"]["owner_id"].as_str() { *lock(&bot().app_owner) = o.to_string(); }
            if let Some(e) = d["application"]["everywhere"].as_bool() { *lock(&bot().everywhere) = e; }
            // the servers come right after (and again every few minutes); the known ones stay meanwhile, so a
            // command that arrives during a resync still knows who the server's owner is
            guild_count_status();
        }
        "GUILD_CREATE" | "GUILD_UPDATE" => {
            let Some(id) = d["id"].as_str() else { return true };
            lock(&bot().guilds).insert(id.to_string(), Guild { owner: d["owner_id"].as_str().unwrap_or("").to_string() });
            guild_count_status();
        }
        "GUILD_DELETE" => {
            if let Some(id) = d["id"].as_str() { lock(&bot().guilds).remove(id); }
            guild_count_status();
        }
        "INTERACTION_CREATE" => {
            if lock(&bot().me).0.is_empty() {
                if let Some(a) = d["application_id"].as_str() { lock(&bot().me).0 = a.to_string(); }
            }
            tauri::async_runtime::spawn(async move { on_command(&d).await });
        }
        _ => {}
    }
    true
}

/// One gateway connection, until it closes.
async fn connect(me: u64) -> After {
    let token = lock(&bot().token).clone();
    let (ws, _) = match tokio_tungstenite::connect_async(gateway()).await {
        Ok(x) => x,
        Err(e) => { set_status(&format!("couldn't reach Discord ({}), trying again soon", short(&e.to_string())), "warn"); return After::Retry; }
    };
    let (mut tx, mut rx) = ws.split();
    let mut seq: Value = Value::Null;
    let mut beat = Duration::from_secs(40);
    let mut next_beat = tokio::time::Instant::now() + beat;
    let mut acked = true;
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            msg = rx.next() => {
                let msg = match msg {
                    Some(Ok(m)) => m,
                    Some(Err(e)) => { set_status(&format!("lost Discord ({}), reconnecting", short(&e.to_string())), "warn"); return After::Retry; }
                    None => { set_status("lost Discord, reconnecting", "warn"); return After::Retry; }
                };
                let text = match msg {
                    Message::Text(t) => t,
                    Message::Close(frame) => return closed(frame.map(|f| u16::from(f.code)).unwrap_or(0)),
                    _ => continue,
                };
                let Ok(p) = serde_json::from_str::<Value>(&text) else { continue };
                if !p["s"].is_null() { seq = p["s"].clone(); }
                match p["op"].as_u64().unwrap_or(99) {
                    10 => {
                        // hello: how often to send a heartbeat, then who we are
                        beat = Duration::from_millis(p["d"]["heartbeat_interval"].as_u64().unwrap_or(41_250));
                        let first = beat.mul_f64(rand::random::<f64>());
                        next_beat = tokio::time::Instant::now() + first;
                        let identify = json!({ "op": 2, "d": {
                            "token": token, "intents": INTENTS,
                            "properties": { "os": std::env::consts::OS, "browser": "moonlit", "device": "moonlit" },
                            // the bot shows as "do not disturb" in the member list
                            "presence": { "status": "dnd", "since": null, "activities": [], "afk": false },
                        }});
                        if tx.send(Message::Text(identify.to_string())).await.is_err() { return After::Retry; }
                    }
                    11 => acked = true,
                    1 => { let _ = tx.send(Message::Text(json!({ "op": 1, "d": seq }).to_string())).await; }
                    7 => return After::Retry, // Discord asks us to reconnect
                    9 => { tokio::time::sleep(Duration::from_secs(2)).await; return After::Retry; } // session invalid
                    0 => dispatch(p["t"].as_str().unwrap_or(""), &p["d"]).await,
                    _ => {}
                }
            }
            _ = tokio::time::sleep_until(next_beat) => {
                if !acked { set_status("Discord stopped answering, reconnecting", "warn"); return After::Retry; }
                acked = false;
                if tx.send(Message::Text(json!({ "op": 1, "d": seq }).to_string())).await.is_err() { return After::Retry; }
                next_beat = tokio::time::Instant::now() + beat;
            }
            _ = tick.tick() => {
                if !current(me) { let _ = tx.send(Message::Close(None)).await; return After::Stop; }
            }
        }
    }
}

fn short(e: &str) -> String { e.chars().take(120).collect() }

fn closed(code: u16) -> After {
    let stop = |m: &str| { set_status(m, "warn"); After::Stop };
    match code {
        4004 => stop("Discord didn't take the token. copy it again (Bot → Reset Token) and save"),
        4013 | 4012 | 4011 | 4010 => stop(&format!("Discord closed the connection (code {}). update moonlit", code)),
        _ => { set_status("Discord closed the connection, reconnecting", "warn"); After::Retry }
    }
}

async fn dispatch(kind: &str, d: &Value) {
    match kind {
        "READY" => {
            let id = d["application"]["id"].as_str().or(d["user"]["id"].as_str()).unwrap_or("").to_string();
            let name = d["user"]["username"].as_str().unwrap_or("").to_string();
            *lock(&bot().me) = (id, name);
            emit("discord:status", lock(&bot().status).clone()); // the page refreshes the invite link
            guild_count_status();
            tauri::async_runtime::spawn(async { setup().await });
        }
        "GUILD_CREATE" => {
            let Some(id) = d["id"].as_str() else { return };
            lock(&bot().guilds).insert(id.to_string(), Guild { owner: d["owner_id"].as_str().unwrap_or("").to_string() });
            guild_count_status();
            let id = id.to_string();
            tauri::async_runtime::spawn(async move { clear_server_commands(&id).await });
        }
        "GUILD_UPDATE" => {
            let Some(id) = d["id"].as_str() else { return };
            lock(&bot().guilds).insert(id.to_string(), Guild { owner: d["owner_id"].as_str().unwrap_or("").to_string() });
        }
        "GUILD_DELETE" => {
            if let Some(id) = d["id"].as_str() { lock(&bot().guilds).remove(id); }
            guild_count_status();
        }
        "INTERACTION_CREATE" => on_command(d).await,
        _ => {}
    }
}

fn authed(r: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    r.header("Authorization", format!("Bot {}", lock(&bot().token).clone()))
}

/// Once connected: who owns the bot, and the slash commands for everywhere (Discord's global
/// commands): in servers with the bot, in DMs with it, and, for people who add moonlit to
/// their account, in any server or DM.
async fn setup() {
    let app = lock(&bot().me).0.clone();
    if app.is_empty() { return; }
    if let Ok(r) = authed(http().get(format!("{}/oauth2/applications/@me", api()))).send().await {
        let v: Value = r.json().await.unwrap_or(Value::Null);
        let owner = v["team"]["owner_user_id"].as_str().or(v["owner"]["id"].as_str()).unwrap_or("").to_string();
        *lock(&bot().app_owner) = owner;
    }
    let put = |list: Value| authed(http().put(format!("{}/applications/{}/commands", api(), app))).json(&list).send();
    let res = put(commands(true)).await;
    let res = match res {
        Ok(r) if r.status().is_success() => { *lock(&bot().everywhere) = true; Ok(r) }
        // User Install is off for this bot: servers and DMs with the bot only
        Ok(r) if r.status().as_u16() == 400 => { *lock(&bot().everywhere) = false; put(commands(false)).await }
        other => other,
    };
    match res {
        Ok(r) if r.status().is_success() => { emit("discord:status", lock(&bot().status).clone()); }
        Ok(r) => set_status(&format!("couldn't add the / commands (Discord said {})", r.status().as_u16()), "warn"),
        Err(e) => set_status(&format!("couldn't add the / commands ({})", short(&e.to_string())), "warn"),
    }
}

/// moonlit 2.1–2.2 put the commands in each server; now they're everywhere, so those copies go
/// (otherwise every command would be listed twice)
async fn clear_server_commands(guild: &str) {
    let app = lock(&bot().me).0.clone();
    if app.is_empty() { return; }
    let _ = authed(http().put(format!("{}/applications/{}/guilds/{}/commands", api(), app, guild))).json(&json!([])).send().await;
}

/// a server the bot is in (yours): there, its owner and mods count, and the one-channel setting
fn my_server(d: &Value) -> Option<String> {
    let g = d["guild_id"].as_str()?;
    lock(&bot().guilds).contains_key(g).then(|| g.to_string())
}

/// who used a command: { id, name, mod, owner }, like a YouTube chat viewer
/// You (the bot's owner) count as the stream owner everywhere; a server's owner and mods count as
/// mods, only in servers the bot is in (not where someone added moonlit to their account).
fn user_of(d: &Value) -> Value {
    let user = if d["member"]["user"].is_object() { &d["member"]["user"] } else { &d["user"] };
    let author_id = user["id"].as_str().unwrap_or("").to_string();
    let mine = my_server(d);
    let app_owner = lock(&bot().app_owner).clone();
    // only you are the stream owner (full access: any song, any length). A server's owner is a mod
    // there: the bot can be in servers that aren't yours (e.g. if it's set to Public Bot).
    let owner = !app_owner.is_empty() && app_owner == author_id;
    let server_owner = mine.as_ref().and_then(|g| lock(&bot().guilds).get(g).map(|g| !g.owner.is_empty() && g.owner == author_id)).unwrap_or(false);
    let perms = if mine.is_some() { d["member"]["permissions"].as_str().and_then(|p| p.parse::<u64>().ok()).unwrap_or(0) } else { 0 };
    let name = [&d["member"]["nick"], &user["global_name"], &user["username"]]
        .iter().find_map(|v| v.as_str().filter(|s| !s.is_empty())).unwrap_or("someone").to_string();
    json!({ "id": format!("discord:{}", author_id), "name": name, "mod": owner || server_owner || is_mod(perms), "owner": owner })
}

fn cut(s: &str, max: usize) -> String {
    if s.chars().count() <= max { return s.to_string(); }
    s.chars().take(max - 1).collect::<String>() + "…"
}

/// The list Discord shows while someone types /sr: songs from the library first (the page knows
/// those, and the request rules for this person), then YouTube results that pass the rules.
/// Discord wants it within 3 seconds.
async fn on_typing(d: &Value) {
    let id = d["id"].as_str().unwrap_or("").to_string();
    let token = d["token"].as_str().unwrap_or("").to_string();
    let query: String = d["data"]["options"].as_array().into_iter().flatten()
        .find(|o| o["focused"].as_bool() == Some(true)).and_then(|o| o["value"].as_str()).unwrap_or("").trim().chars().take(100).collect();
    let (_, _, only) = settings();
    let here = only.is_empty() || my_server(d).is_none() || d["channel_id"].as_str() == Some(only.as_str());
    let mut choices: Vec<Value> = Vec::new();
    let kind = d["data"]["name"].as_str().unwrap_or("");
    if here && (kind == "sr" || kind == "playlist") {
        let (tx, rx) = tokio::sync::oneshot::channel();
        lock(&bot().asking).insert(id.clone(), tx);
        emit("discord:suggest", json!({ "req": id, "query": query, "user": user_of(d), "kind": kind }));
        let page = tokio::time::timeout(Duration::from_millis(1200), rx).await.ok().and_then(|r| r.ok()).unwrap_or(Value::Null);
        lock(&bot().asking).remove(&id);
        if page["on"].as_bool() == Some(true) {
            for l in page["library"].as_array().into_iter().flatten().take(10) {
                let (Some(name), Some(value)) = (l["name"].as_str(), l["value"].as_str()) else { continue };
                if value.is_empty() || value.chars().count() > 100 { continue; }
                let icon = if l["playlist"].as_bool() == Some(true) || kind == "playlist" { "🎶" } else { "📁" };
                choices.push(json!({ "name": cut(&format!("{} {}", icon, name), 100), "value": value }));
            }
            let r = &page["rules"];
            let looks_like_link = query.contains("://") || query.contains("youtu");
            if kind == "sr" && query.chars().count() >= 2 && !looks_like_link && r.is_object() {
                let list = |k: &str| r[k].as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>();
                let found = tokio::time::timeout(Duration::from_millis(1500), crate::downloader::suggest(
                    &query, &list("channels"), r["anyChannel"].as_bool().unwrap_or(false), r["maxSeconds"].as_f64().unwrap_or(600.0), &list("blocked"),
                )).await.unwrap_or_default();
                for (vid, title, channel, secs) in found.into_iter().take(25usize.saturating_sub(choices.len()).min(10)) {
                    let time = format!("{}:{:02}", (secs as u64) / 60, (secs as u64) % 60);
                    let tail = format!(" · {} · {}", cut(&channel, 30), time);
                    let name = format!("▶ {}{}", cut(&title, 100 - 2 - tail.chars().count()), tail);
                    choices.push(json!({ "name": name, "value": format!("https://youtu.be/{}", vid) }));
                }
            }
        }
    }
    let body = json!({ "type": 8, "data": { "choices": choices } });
    let _ = http().post(format!("{}/interactions/{}/{}/callback", api(), id, token)).json(&body).send().await;
}

async fn on_command(d: &Value) {
    if d["type"].as_u64() == Some(4) { return on_typing(d).await; } // someone is typing /sr
    if d["type"].as_u64() != Some(2) { return; } // only slash commands
    let id = d["id"].as_str().unwrap_or("").to_string();
    let token = d["token"].as_str().unwrap_or("").to_string();
    if id.is_empty() || token.is_empty() { return; }
    let channel = d["channel_id"].as_str().unwrap_or("");
    let (_, _, only) = settings();
    // the one-channel setting is for your servers; DMs and other places still work
    if !only.is_empty() && only != channel && my_server(d).is_some() {
        // only the person who asked sees this
        let body = json!({ "type": 4, "data": { "content": format!("I only answer in <#{}>.", only), "flags": 64, "allowed_mentions": { "parse": [] } } });
        let _ = http().post(format!("{}/interactions/{}/{}/callback", api(), id, token)).json(&body).send().await;
        return;
    }
    let cmd = d["data"]["name"].as_str().unwrap_or("").to_string();
    let args: String = d["data"]["options"].as_array().into_iter().flatten()
        .find(|o| o["name"] == "song" || o["name"] == "playlist").and_then(|o| o["value"].as_str()).unwrap_or("").trim().chars().take(300).collect();
    // "thinking…" first: Discord wants an answer within 3 seconds, downloads take longer
    let deferred = http().post(format!("{}/interactions/{}/{}/callback", api(), id, token)).json(&json!({ "type": 5 })).send().await;
    if !deferred.map(|r| r.status().is_success()).unwrap_or(false) { return; }
    let to = json!({ "token": token });
    // nothing should stay "thinking…": after 14 minutes (Discord allows 15), say so
    let t = token.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(14 * 60)).await;
        if !lock(&bot().answered).remove(&t) { say(&json!({ "token": t }), "couldn't answer that one, sorry.").await; }
        lock(&bot().answered).remove(&t);
    });
    if cmd == "nowplaying" {
        return say(&to, &chat::reply_for(&overlay::get().now())).await;
    }
    if !["sr", "playlist", "playlists", "queue", "skip", "wrongsong", "uptime", "aboutme"].contains(&cmd.as_str()) {
        return say(&to, "moonlit doesn't know that command.").await;
    }
    // the player answers these (it knows the library, the queue and OBS), back to this command
    emit("chat:command", json!({ "cmd": cmd, "args": args, "user": user_of(d), "to": { "discord": to } }));
}

/* ───────────── answering ───────────── */
fn http() -> reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder()
        .user_agent(concat!("DiscordBot (https://github.com/elliesxofc/musicplayer, ", env!("CARGO_PKG_VERSION"), ")"))
        .timeout(Duration::from_secs(20))
        .build().unwrap_or_default()).clone()
}

/// The answer to a slash command (Discord allows 2000 characters; longer answers go in parts).
/// The first fills in the "thinking…" message, more come after it. Nobody gets pinged, not even
/// by an @everyone inside a song's name.
pub async fn say(to: &Value, text: &str) {
    let token = to["token"].as_str().unwrap_or("").to_string();
    let app = lock(&bot().me).0.clone();
    let ok = |s: &str| !s.is_empty() && s.len() < 1000 && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if !ok(&token) || app.is_empty() { return; }
    let text: String = text.chars().take(4000).collect();
    for part in chat::split_message(&text, 1900) {
        let first = lock(&bot().answered).insert(token.clone());
        let body = json!({ "content": part, "allowed_mentions": { "parse": [] } });
        let hook = format!("{}/webhooks/{}/{}", api(), app, token);
        for _attempt in 0..2 {
            let req = if first { http().patch(format!("{}/messages/@original", hook)) } else { http().post(&hook) };
            match req.json(&body).send().await {
                Ok(r) if r.status().is_success() => break,
                Ok(r) if r.status().as_u16() == 429 => {
                    let v: Value = r.json().await.unwrap_or(Value::Null);
                    let secs = v["retry_after"].as_f64().unwrap_or(1.0).clamp(0.1, 10.0);
                    tokio::time::sleep(Duration::from_secs_f64(secs)).await;
                }
                Ok(r) => { set_status(&format!("couldn't answer a command (Discord said {})", r.status().as_u16()), "warn"); return; }
                Err(e) => { set_status(&format!("couldn't answer a command ({})", short(&e.to_string())), "warn"); return; }
            }
        }
    }
}

/* ───────────── what the page asks ───────────── */
// the page's part of the suggestions: { on, library: [{ name, value }], rules }
#[tauri::command]
pub fn discord_suggestions(req: String, answer: Value) {
    if let Some(tx) = lock(&bot().asking).remove(&req) { let _ = tx.send(answer); }
}

#[tauri::command]
pub fn discord_get() -> Value {
    let (enabled, token, channel) = settings();
    let app = lock(&bot().me).0.clone();
    let invite = if app.is_empty() { String::new() } else {
        format!("https://discord.com/oauth2/authorize?client_id={}&scope=bot+applications.commands&permissions={}", app, INVITE_PERMISSIONS)
    };
    // add moonlit to your Discord account: the commands then work in any server or DM
    let account = if app.is_empty() || !*lock(&bot().everywhere) { String::new() } else {
        format!("https://discord.com/oauth2/authorize?client_id={}&integration_type=1&scope=applications.commands", app)
    };
    json!({ "enabled": enabled, "bridge": bridged(), "hasToken": !token.is_empty(), "channel": channel, "invite": invite, "account": account,
            "everywhere": *lock(&bot().everywhere), "connected": !app.is_empty(), "status": lock(&bot().status).clone() })
}

// token: a new one to save, '' to forget it, or left out to keep the saved one
#[tauri::command]
pub fn discord_set(next: Value) -> Value {
    let Some(next) = next.as_object() else { return Value::Null };
    let mut c = config::get("discord");
    if !c.is_object() { c = json!({}); }
    if let Some(b) = next.get("enabled").and_then(|v| v.as_bool()) { c["enabled"] = json!(b); }
    if let Some(b) = next.get("bridge").and_then(|v| v.as_bool()) { c["bridge"] = json!(b); }
    if let Some(s) = next.get("token").and_then(|v| v.as_str()) {
        let t = clean_token(s);
        c["token"] = if t.is_empty() { Value::Null } else { secrets::seal(&t) };
    }
    if let Some(s) = next.get("channel").and_then(|v| v.as_str()) {
        let s = s.trim();
        match parse_channel(s) {
            Some(id) => c["channel"] = json!(id),
            None if s.is_empty() => c["channel"] = json!(""),
            None => {
                set_status("that channel isn't a channel link or ID (right-click the channel → Copy Link)", "warn");
                return discord_get();
            }
        }
    }
    config::set("discord", c);
    start_saved();
    discord_get()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channels() {
        assert_eq!(parse_channel("https://discord.com/channels/111111111111111111/222222222222222222").as_deref(), Some("222222222222222222"));
        assert_eq!(parse_channel(" 222222222222222222 ").as_deref(), Some("222222222222222222"));
        assert_eq!(parse_channel("<#222222222222222222>").as_deref(), Some("222222222222222222"));
        assert_eq!(parse_channel("general"), None);
        assert_eq!(parse_channel(""), None);
    }

    #[test]
    fn tokens() {
        assert_eq!(clean_token(" Bot abc.def.ghi "), "abc.def.ghi");
        assert_eq!(clean_token("\"abc.def\""), "abc.def");
    }

    #[test]
    fn mods() {
        assert!(!is_mod(1024 | 2048));
        assert!(is_mod(MANAGE_MESSAGES | 1024));
        assert!(is_mod(ADMINISTRATOR));
    }

    #[test]
    fn command_list() {
        let c = commands(true);
        let names: Vec<&str> = c.as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["nowplaying", "sr", "playlist", "playlists", "queue", "skip", "wrongsong", "uptime", "aboutme"]);
        for x in c.as_array().unwrap() { assert!(x["description"].as_str().unwrap().len() <= 100); assert_eq!(x["contexts"], json!([0, 1, 2])); }
        assert_eq!(commands(false)[0]["integration_types"], json!([0]));
    }
}
