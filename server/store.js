
// РҐСЂР°РЅРёР»РёС‰Рµ В«Р–РµР»РµР·РЅРѕРіРѕ РїРёРєСЃРµР»СЏВ».
// РџРѕ СѓРјРѕР»С‡Р°РЅРёСЋ РёСЃРїРѕР»СЊР·СѓРµС‚ SQLite (better-sqlite3). Р•СЃР»Рё РїР°РєРµС‚ РЅРµ СЃРѕР±СЂР°Р»СЃСЏ
// РЅР° С…РѕСЃС‚РёРЅРіРµ, Р°РІС‚РѕРјР°С‚РёС‡РµСЃРєРё РїРµСЂРµРєР»СЋС‡Р°РµС‚СЃСЏ РЅР° JSON-С„Р°Р№Р» (С‚РѕС‚ Р¶Рµ API).
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Р¤РёРєСЃРёСЂРѕРІР°РЅРЅС‹Рµ РїР°СЂР°РјРµС‚СЂС‹ (СЃРёРЅС…СЂРѕРЅРёР·РёСЂРѕРІР°РЅС‹ СЃ С„СЂРѕРЅС‚РµРЅРґРѕРј)
const SUBSCRIPTIONS = {
  none:    { name: "Р‘РµР· РїРѕРґРїРёСЃРєРё",  limit: 5,  photo: 5 },
  base:    { name: "Base",          limit: 10, photo: 10 },
  pro:     { name: "Professional",  limit: 20, photo: 15 },
  premium: { name: "Premium",       limit: 40, photo: 20 },
};
const PLAN_PRICES = {
  base:    { m: 99,   d6: 399,   y: 699 },
  pro:     { m: 249,  d6: 1299,  y: 1999 },
  premium: { m: 349,  d6: 1999,  y: 3499 },
};
const ADMIN_PHONE = "+7 999 559 58 48";

function normalizePhone(p) {
  return String(p || "").replace(/[^\d+]/g, "").replace(/^8(?=\d)/, "+7");
}
const ADMIN_NORMALIZED = normalizePhone(ADMIN_PHONE);
function hashPassword(p) {
  return crypto.createHash("sha256").update("zhp::" + p).digest("hex");
}
function uid() {
  return crypto.randomBytes(8).toString("hex");
}

// ---------- Р¤Р°Р№Р»РѕРІС‹Р№ РґРІРёРіР°С‚РµР»СЊ (Р·Р°РїР°СЃРЅРѕР№) ----------
function jsonEngine(dbPath) {
  const data = { users: [], ads: [], favorites: {}, chats: {}, unread: {}, payments: [] };
  if (fs.existsSync(dbPath)) {
    try { Object.assign(data, JSON.parse(fs.readFileSync(dbPath, "utf8"))); } catch (e) { /* ignore */ }
  }
  let timer = null;
  function save() {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath + ".tmp", JSON.stringify(data));
    fs.renameSync(dbPath + ".tmp", dbPath);
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(save, 200); }
  return {
    load() { return data; },
    snapshot() { return JSON.parse(JSON.stringify(data)); },
    commit() { schedule(); },
    done() { clearTimeout(timer); save(); },
  };
}

// ---------- SQLite РґРІРёРіР°С‚РµР»СЊ ----------
let sqliteModule = null;
try { sqliteModule = require("better-sqlite3"); } catch (e) { sqliteModule = null; }

function sqliteEngine(dbPath) {
  try { fs.mkdirSync(path.dirname(dbPath), { recursive: true }); } catch (e) {}
  const db = new sqliteModule(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  function load() {
    const raw = db.prepare("SELECT v FROM kv WHERE k='d'").get();
    const data = raw ? JSON.parse(raw.v) : { users: [], ads: [], favorites: {}, chats: {}, unread: {}, payments: [] };
    return data;
  }
  return {
    load() { return load(); },
    snapshot() { return JSON.parse(JSON.stringify(load())); },
    commit(data) {
      db.prepare("INSERT INTO kv(k,v) VALUES('d',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
        .run(JSON.stringify(data));
    },
    done() { try { db.close(); } catch (e) {} },
  };
}

class Store {
  constructor(dbPath) {
    this.engine = sqliteModule ? sqliteEngine(dbPath) : jsonEngine(dbPath);
    this.data = this.engine.load();
  }
  snapshot() { return { ...this.data, users: this.data.users.map(u => ({ ...u })), ads: this.data.ads.map(a => ({ ...a })) }; }
  commit() { this.engine.commit(this.data); }
  save() { this.commit(); }
  done() { this.engine.done(); }

  // ----- Users / auth -----
  findByPhone(phone) { return this.data.users.find(u => u.phone === normalizePhone(phone)); }
  findById(id) { return this.data.users.find(u => u.id === id); }
  findUserByToken(token) { return this.data.users.find(u => u.token === token); }
  register({ phoneRaw, name, password }) {
    const phone = normalizePhone(phoneRaw);
    if (this.findByPhone(phone)) return { error: "РђРєРєР°СѓРЅС‚ СЃ С‚Р°РєРёРј РЅРѕРјРµСЂРѕРј СѓР¶Рµ СЃСѓС‰РµСЃС‚РІСѓРµС‚." };
    const user = {
      id: uid(), phone, name: String(name).slice(0, 30),
      password: hashPassword(password), sub: "none", subUntil: null,
      token: crypto.randomBytes(16).toString("hex"), createdAt: Date.now(),
    };
    this.data.users.push(user);
    this.commit();
    return this.publicUser(user);
  }
  login({ phoneRaw, password }) {
    const phone = normalizePhone(phoneRaw);
    const user = this.findByPhone(phone);
    if (!user) return { error: "РђРєРєР°СѓРЅС‚ СЃ С‚Р°РєРёРј РЅРѕРјРµСЂРѕРј РЅРµ РЅР°Р№РґРµРЅ." };
    if (user.password !== hashPassword(password)) return { error: "РќРµРІРµСЂРЅС‹Р№ РїР°СЂРѕР»СЊ." };
    user.token = crypto.randomBytes(16).toString("hex");
    this.commit();
    return this.publicUser(user);
  }
  publicUser(u) {
    return {
      id: u.id, phone: u.phone, name: u.name, sub: u.sub, subUntil: u.subUntil,
      token: u.token, isAdmin: normalizePhone(u.phone) === ADMIN_PHONE,
      limit: SUBSCRIPTIONS[u.sub || "none"].limit,
      photoLimit: SUBSCRIPTIONS[u.sub || "none"].photo,
    };
  }
  isAdminPhone(phone) { return normalizePhone(phone) === ADMIN_NORMALIZED; }

  // ----- Ads -----
  getAds() { return this.data.ads.slice().sort((a, b) => b.createdAt - a.createdAt); }
  getAd(id) { return this.data.ads.find(a => a.id === id); }
  myAds(userId) { return this.getAds().filter(a => a.ownerId === userId); }
  countMyAds(userId) { return this.data.ads.filter(a => a.ownerId === userId).length; }
  createAd(userId, { title, category, price, description, photos }) {
    const user = this.findById(userId);
    const sub = SUBSCRIPTIONS[user ? user.sub : "none"] || SUBSCRIPTIONS.none;
    const count = this.countMyAds(userId);
    if (count >= sub.limit) return { error: `Р›РёРјРёС‚ РѕР±СЉСЏРІР»РµРЅРёР№ РёСЃС‡РµСЂРїР°РЅ (${sub.limit}).` };
    const p = Array.isArray(photos) ? photos.slice(0, sub.photo) : [];
    const ad = { id: uid(), ownerId: userId, title: String(title || "").slice(0, 80),
      category, price: Number(price) || 0, description: String(description || "").slice(0, 2000),
      photos: p, createdAt: Date.now() };
    this.data.ads.push(ad);
    this.commit();
    return ad;
  }
  updateAd(userId, adId, patch) {
    const ad = this.getAd(adId);
    if (!ad) return { error: "РћР±СЉСЏРІР»РµРЅРёРµ РЅРµ РЅР°Р№РґРµРЅРѕ." };
    if (ad.ownerId !== userId) return { error: "РќРµС‚ РїСЂР°РІ." };
    const user = this.findById(userId);
    const sub = SUBSCRIPTIONS[user ? user.sub : "none"] || SUBSCRIPTIONS.none;
    Object.assign(ad, {
      title: String(patch.title || "").slice(0, 80),
      category: patch.category, price: Number(patch.price) || 0,
      description: String(patch.description || "").slice(0, 2000),
      photos: Array.isArray(patch.photos) ? patch.photos.slice(0, sub.photo) : ad.photos,
    });
    this.commit();
    return ad;
  }
  deleteAd(userId, adId) {
    const ad = this.getAd(adId);
    if (!ad) return { error: "РћР±СЉСЏРІР»РµРЅРёРµ РЅРµ РЅР°Р№РґРµРЅРѕ." };
    if (ad.ownerId !== userId) return { error: "РќРµС‚ РїСЂР°РІ." };
    this.data.ads = this.data.ads.filter(a => a.id !== adId);
    for (const uidU of Object.keys(this.data.favorites)) {
      this.data.favorites[uidU] = (this.data.favorites[uidU] || []).filter(x => x !== adId);
    }
    this.commit();
    return { ok: true };
  }

  // ----- Favorites -----
  getFavIds(userId) { return (this.data.favorites[userId] || []); }
  toggleFav(userId, adId) {
    const list = (this.data.favorites[userId] = this.data.favorites[userId] || []);
    const i = list.indexOf(adId);
    if (i >= 0) { list.splice(i, 1); } else { list.push(adId); }
    this.commit();
    return { ok: true, ids: list };
  }

  // ----- Chat -----
  chatKey(a, b) { return [a, b].sort().join("__"); }
  getChat(a, b) { return (this.data.chats[this.chatKey(a, b)] || []); }
  sendMessage(from, to, text) {
    const k = this.chatKey(from, to);
    const arr = (this.data.chats[k] = this.data.chats[k] || []);
    arr.push({ from, text: String(text).trim().slice(0, 2000), when: new Date().toISOString() });
    if (!this.data.unread[to]) this.data.unread[to] = {};
    this.data.unread[to][from] = true;
    this.commit();
    return { ok: true };
  }
  interlocutors(userId) {
    const set = new Set();
    for (const k of Object.keys(this.data.chats)) {
      const [a, b] = k.split("__");
      if (a === userId) set.add(b); else if (b === userId) set.add(a);
    }
    return Array.from(set);
  }
  unreadCount(userId) {
    const m = this.data.unread[userId] || {};
    return Object.keys(m).filter(k => m[k]).length;
  }
  clearUnread(userId, other) {
    if (this.data.unread[userId]) { this.data.unread[userId][other] = false; }
    this.commit();
  }

  // ----- Payments / admin -----
  submitPayment(userId, { plan, term }) {
    if (!PLAN_PRICES[plan]) return { error: "РќРµРёР·РІРµСЃС‚РЅР°СЏ РїРѕРґРїРёСЃРєР°." };
    if (!PLAN_PRICES[plan][term]) return { error: "РќРµРёР·РІРµСЃС‚РЅС‹Р№ СЃСЂРѕРє." };
    const pending = this.data.payments.find(p => p.userId === userId && p.status === "pending");
    if (pending) return { error: "РЈ РІР°СЃ СѓР¶Рµ РµСЃС‚СЊ Р·Р°СЏРІРєР° РЅР° РїРѕРґС‚РІРµСЂР¶РґРµРЅРёРµ РѕРїР»Р°С‚С‹." };
    const pm = { id: uid(), userId, plan, term,
      months: { m: 1, d6: 6, y: 12 }[term],
      amount: PLAN_PRICES[plan][term], status: "pending", createdAt: Date.now() };
    this.data.payments.push(pm);
    this.commit();
    return { ok: true, payment: pm };
  }
  pendingPayments() {
    return this.data.payments.filter(p => p.status === "pending").sort((a, b) => b.createdAt - a.createdAt);
  }
  paymentHistory() {
    return this.data.payments.filter(p => p.status !== "pending").sort((a, b) => b.createdAt - a.createdAt);
  }
  approvePayment(pmId) {
    const pm = this.data.payments.find(p => p.id === pmId);
    if (!pm) return { error: "Р—Р°СЏРІРєР° РЅРµ РЅР°Р№РґРµРЅР°." };
    const u = this.findById(pm.userId);
    if (!u) return { error: "РџРѕР»СЊР·РѕРІР°С‚РµР»СЊ РЅРµ РЅР°Р№РґРµРЅ." };
    pm.status = "approved";
    const start = u.subUntil && new Date(u.subUntil) > new Date() ? new Date(u.subUntil) : new Date();
    start.setMonth(start.getMonth() + pm.months);
    u.sub = pm.plan; u.subUntil = start.getTime();
    this.commit();
    return { ok: true, until: u.subUntil, sub: pm.plan };
  }
  rejectPayment(pmId) {
    const pm = this.data.payments.find(p => p.id === pmId);
    if (!pm) return { error: "Р—Р°СЏРІРєР° РЅРµ РЅР°Р№РґРµРЅР°." };
    pm.status = "rejected";
    this.commit();
    return { ok: true };
  }

  static get SUBSCRIPTIONS() { return SUBSCRIPTIONS; }
  static get PLAN_PRICES() { return PLAN_PRICES; }
  static get ADMIN_PHONE() { return ADMIN_PHONE; }
  static normalizePhone() { return normalizePhone; }
}

module.exports = Store;
