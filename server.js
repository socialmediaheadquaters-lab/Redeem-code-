require('dotenv').config();

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '49176';
const DATA_FILE = path.join(__dirname, 'data.json');

const ORDER_STATUSES = ['Pending', 'In Progress', 'Delivered'];
const BUYER_STATUSES = ['Pending', 'Approved', 'Rejected'];

// -------------------- JSON Database Helpers --------------------
function loadData() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      return {
        orders: [],
        buyers: [],
        approvedBuyers: [],
        counters: { orders: 0, buyers: 0 }
      };
    }
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      buyers: Array.isArray(parsed.buyers) ? parsed.buyers : [],
      approvedBuyers: Array.isArray(parsed.approvedBuyers) ? parsed.approvedBuyers : [],
      counters: {
        orders: Number(parsed.counters && parsed.counters.orders) || 0,
        buyers: Number(parsed.counters && parsed.counters.buyers) || 0
      }
    };
  } catch (err) {
    console.error('Failed to read data.json:', err.message);
    return {
      orders: [],
      buyers: [],
      approvedBuyers: [],
      counters: { orders: 0, buyers: 0 }
    };
  }
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireAdmin(req, res, next) {
  const headerPw = req.headers['x-admin-password'] || '';
  if (!safeEqual(headerPw, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Unauthorized: invalid admin password' });
  }
  next();
}

function makeOrderId(num) {
  return `RC-${new Date().getFullYear()}-${String(num).padStart(4, '0')}`;
}

function makeBuyerId(num) {
  return `BY-${new Date().getFullYear()}-${String(num).padStart(4, '0')}`;
}

function syncApprovedBuyers(db) {
  db.approvedBuyers = db.buyers
    .filter((b) => b.status === 'Approved')
    .map((b) => ({
      id: b.id,
      name: b.name,
      phone: b.phone,
      details: b.details || '',
      approvedAt: b.approvedAt || new Date().toISOString()
    }));
}

// -------------------- Health --------------------
app.get('/api/health', (req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

// -------------------- Public Visitor Endpoints --------------------

// Submit a redeem code order
app.post('/api/orders', (req, res) => {
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const amount = Math.round(Number(req.body.amount));
  const deadline = String(req.body.deadline || '').trim();
  const deadlineTime = String(req.body.deadlineTime || '').trim();
  const details = String(req.body.details || '').trim();

  if (name.length < 2) {
    return res.status(400).json({ error: 'Full name must be at least 2 characters.' });
  }
  if (!/^[+\d\s().-]{7,20}$/.test(phone)) {
    return res.status(400).json({ error: 'Please provide a valid phone number.' });
  }
  if (!Number.isFinite(amount) || amount < 10 || amount > 10000) {
    return res.status(400).json({ error: 'Amount must be between 10 and 10000.' });
  }
  if (!deadline) {
    return res.status(400).json({ error: 'Deadline date is required.' });
  }

  const db = loadData();
  db.counters.orders += 1;
  const order = {
    id: makeOrderId(db.counters.orders),
    name,
    phone,
    amount,
    deadline,
    deadlineTime,
    details,
    status: 'Pending',
    submittedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  db.orders.unshift(order);
  saveData(db);

  res.status(201).json({ success: true, order });
});

// Submit a "Become a Buyer" request
app.post('/api/buyers', (req, res) => {
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const details = String(req.body.details || '').trim();

  if (name.length < 2) {
    return res.status(400).json({ error: 'Full name must be at least 2 characters.' });
  }
  if (!/^[+\d\s().-]{7,20}$/.test(phone)) {
    return res.status(400).json({ error: 'Please provide a valid phone number.' });
  }

  const db = loadData();
  db.counters.buyers += 1;
  const buyer = {
    id: makeBuyerId(db.counters.buyers),
    name,
    phone,
    details,
    status: 'Pending',
    submittedAt: new Date().toISOString(),
    approvedAt: null
  };

  db.buyers.unshift(buyer);
  saveData(db);

  res.status(201).json({ success: true, buyer });
});

// -------------------- Admin Endpoints (x-admin-password) --------------------

// List all orders
app.get('/api/admin/orders', requireAdmin, (req, res) => {
  const db = loadData();
  res.json({ success: true, orders: db.orders });
});

// Update order status or details
app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const db = loadData();
  const order = db.orders.find((o) => o.id === req.params.id);
  if (!order) {
    return res.status(404).json({ error: 'Order not found.' });
  }

  if (req.body.status !== undefined) {
    const status = String(req.body.status);
    if (!ORDER_STATUSES.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${ORDER_STATUSES.join(', ')}` });
    }
    order.status = status;
  }
  if (req.body.details !== undefined) {
    order.details = String(req.body.details).trim();
  }
  if (req.body.deadline !== undefined) {
    order.deadline = String(req.body.deadline).trim();
  }
  if (req.body.deadlineTime !== undefined) {
    order.deadlineTime = String(req.body.deadlineTime).trim();
  }
  if (req.body.amount !== undefined) {
    const amt = Math.round(Number(req.body.amount));
    if (!Number.isFinite(amt) || amt < 10 || amt > 10000) {
      return res.status(400).json({ error: 'Amount must be between 10 and 10000.' });
    }
    order.amount = amt;
  }

  order.updatedAt = new Date().toISOString();
  saveData(db);
  res.json({ success: true, order });
});

// Delete an order
app.delete('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const db = loadData();
  const before = db.orders.length;
  db.orders = db.orders.filter((o) => o.id !== req.params.id);
  if (db.orders.length === before) {
    return res.status(404).json({ error: 'Order not found.' });
  }
  saveData(db);
  res.json({ success: true });
});

// List all buyer requests
app.get('/api/admin/buyers', requireAdmin, (req, res) => {
  const db = loadData();
  res.json({ success: true, buyers: db.buyers });
});

// List only approved buyers
app.get('/api/admin/approved-buyers', requireAdmin, (req, res) => {
  const db = loadData();
  res.json({ success: true, approvedBuyers: db.approvedBuyers });
});

// Update buyer status (Pending / Approved / Rejected) and sync approvedBuyers list
app.patch('/api/admin/buyers/:id', requireAdmin, (req, res) => {
  const db = loadData();
  const buyer = db.buyers.find((b) => b.id === req.params.id);
  if (!buyer) {
    return res.status(404).json({ error: 'Buyer request not found.' });
  }

  const status = String(req.body.status || '');
  if (!BUYER_STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${BUYER_STATUSES.join(', ')}` });
  }

  buyer.status = status;
  if (status === 'Approved') {
    buyer.approvedAt = buyer.approvedAt || new Date().toISOString();
  } else {
    buyer.approvedAt = null;
  }

  if (req.body.details !== undefined) {
    buyer.details = String(req.body.details).trim();
  }

  syncApprovedBuyers(db);
  saveData(db);
  res.json({ success: true, buyer, approvedBuyers: db.approvedBuyers });
});

// Delete a buyer request (and remove from approvedBuyers if present)
app.delete('/api/admin/buyers/:id', requireAdmin, (req, res) => {
  const db = loadData();
  const before = db.buyers.length;
  db.buyers = db.buyers.filter((b) => b.id !== req.params.id);
  if (db.buyers.length === before) {
    return res.status(404).json({ error: 'Buyer request not found.' });
  }
  syncApprovedBuyers(db);
  saveData(db);
  res.json({ success: true });
});

app.listen(PORT, () => {
  console.log(`CodeDesk backend running at http://localhost:${PORT}`);
});
