// «Железный пиксель» — сервер. Один процесс: общий API + раздача фронтенда.
"use strict";

const path = require("path");
const os = require("os");
const express = require("express");
const Store = require("./store");

// Путь к базе данных. На Railway можно примонтировать том в /data.
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR ||
  process.env.RAILWAY_VOLUME_MOUNT_PATH ||
  path.join(os.tmpdir(), "zhp"); // эфемерный по умолчанию (бесплатные тарифы)
const DB_PATH = path.join(DATA_DIR, "zhp.db");

process.env.DATA_DIR_ROOT = DATA_DIR;

const app = express();
const store = new Store(DB_PATH);

app.use(express.json({ limit: "6mb" })); // фото как data-url (сжимаются в браузере)
app.use(express.static(path.join(__dirname, "public")));

// ---------- auth ----------
function requireAuth(req, res, next) {
  const h = req.headers.authorization || "";
  const token = h.replace(/^Bearer\s+/i, "");
  const user = token ? store.findUserByToken(token) : null;
  if (!user) return res.status(401).json({ error: "Требуется вход." });
  req.user = user;
  next();
}
function requireAdmin(req, res, next) {
  if (!store.isAdminPhone(req.user.phone)) return res.status(403).json({ error: "Нет прав администратора." });
  next();
}

app.get("/health", (req, res) => res.json({ ok: true, dataDir: DATA_DIR, storage: "sqlite" }));

app.post("/api/register", (req, res) => {
  const r = store.register({ phoneRaw: req.body.phone, name: req.body.name, password: req.body.password });
  if (r.error) return res.status(400).json(r);
  res.json({ user: r });
});
app.post("/api/login", (req, res) => {
  const r = store.login({ phoneRaw: req.body.phone, password: req.body.password });
  if (r.error) return res.status(401).json(r);
  res.json({ user: r });
});

// ---------- me + ads ----------
app.get("/api/me", requireAuth, (req, res) => res.json({ user: store.publicUser(req.user) }));
app.get("/api/ads", (req, res) => {
  const ads = store.getAds().map(a => ({ ...a, photos: a.photos.length ? [a.photos[0]] : [] }));
  res.json({ ads });
});
app.get("/api/ads/:id", (req, res) => {
  const a = store.getAd(req.params.id);
  if (!a) return res.status(404).json({ error: "Не найдено." });
  const seller = store.findById(a.ownerId);
  res.json({ ad: a, seller: seller ? { name: seller.name, phone: seller.phone, id: seller.id } : null });
});

app.post("/api/ads", requireAuth, (req, res) => {
  const r = store.createAd(req.user.id, req.body);
  if (r.error) return res.status(400).json(r);
  res.json({ ad: r });
});
app.put("/api/ads/:id", requireAuth, (req, res) => {
  const r = store.updateAd(req.user.id, req.params.id, req.body);
  if (r.error) return res.status(403).json(r);
  res.json({ ad: r });
});
app.delete("/api/ads/:id", requireAuth, (req, res) => {
  const r = store.deleteAd(req.user.id, req.params.id);
  if (r.error) return res.status(403).json(r);
  res.json(r);
});
app.get("/api/my-ads", requireAuth, (req, res) => res.json({ ads: store.myAds(req.user.id) }));

// ---------- favorites ----------
app.get("/api/favorites", requireAuth, (req, res) => {
  const ids = store.getFavIds(req.user.id);
  const ads = ids.map(id => store.getAd(id)).filter(Boolean);
  res.json({ ids, ads });
});
app.post("/api/favorites/:adId/toggle", requireAuth, (req, res) => {
  res.json(store.toggleFav(req.user.id, req.params.adId));
});

// ---------- chat ----------
app.get("/api/chats", requireAuth, (req, res) => {
  const interlocutors = store.interlocutors(req.user.id);
  const list = interlocutors.map(o => {
    const u = store.findById(o);
    const msgs = store.getChat(req.user.id, o);
    return { with: o, name: u ? u.name : "Пользователь", phone: u ? u.phone : "",
      msgs, unread: !!(store.data.unread[req.user.id] || {})[o] };
  });
  res.json({ chats: list, unreadTotal: store.unreadCount(req.user.id) });
});
app.post("/api/chat/:to", requireAuth, (req, res) => {
  if (req.params.to === req.user.id) return res.status(400).json({ error: "Нельзя писать себе." });
  const r = store.sendMessage(req.user.id, req.params.to, req.body.text);
  res.json(r);
});
app.post("/api/chat/:other/read", requireAuth, (req, res) => {
  store.clearUnread(req.user.id, req.params.other);
  res.json({ ok: true });
});

// ---------- plans / payments / admin ----------
app.get("/api/plans", requireAuth, (req, res) => {
  res.json({ me: store.publicUser(req.user), prices: Store.PLAN_PRICES, subs: Store.SUBSCRIPTIONS });
});
app.post("/api/payments/submit", requireAuth, (req, res) => {
  const r = store.submitPayment(req.user.id, req.body);
  if (r.error) return res.status(400).json(r);
  res.json(r);
});
app.get("/api/admin/payments/pending", requireAuth, requireAdmin, (req, res) => {
  const pending = store.pendingPayments().map(p => ({ ...p, user: store.publicUser(store.findById(p.userId)) }));
  res.json({ payments: pending });
});
app.get("/api/admin/payments/history", requireAuth, requireAdmin, (req, res) => {
  res.json({ payments: store.paymentHistory() });
});
app.post("/api/admin/payments/:id/approve", requireAuth, requireAdmin, (req, res) => {
  const r = store.approvePayment(req.params.id);
  if (r.error) return res.status(400).json(r);
  res.json(r);
});
app.post("/api/admin/payments/:id/reject", requireAuth, requireAdmin, (req, res) => {
  const r = store.rejectPayment(req.params.id);
  if (r.error) return res.status(400).json(r);
  res.json(r);
});

app.listen(PORT, () => {
  console.log(`Железный пиксель: http://localhost:${PORT} (база: ${DB_PATH})`);
});

// Graceful shutdown
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { try { store.done(); } catch (e) {} process.exit(0); });
}