require("dotenv").config();
const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const { Pool, Client } = require("pg");
const path = require("path");
const cors = require("cors");

const PORT = process.env.PORT || 3000;

const DB_CONFIG = {
  host:     process.env.DB_HOST     || "localhost",
  port:     parseInt(process.env.DB_PORT || "5432"),
  database: process.env.DB_NAME     || "ordersdb",
  user:     process.env.DB_USER     || "postgres",
  password: process.env.DB_PASSWORD || "postgres",
};

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "../client")));

const queryPool = new Pool(DB_CONFIG);

app.get("/api/orders", async (req, res) => {
  try {
    const { rows } = await queryPool.query("SELECT * FROM orders ORDER BY updated_at DESC");
    res.json({ success: true, orders: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/orders", async (req, res) => {
  const { customer_name, product_name, status = "pending" } = req.body;
  if (!customer_name || !product_name) {
    return res.status(400).json({ error: "customer_name and product_name required" });
  }
  try {
    const { rows } = await queryPool.query(
      `INSERT INTO orders (customer_name, product_name, status) VALUES ($1, $2, $3) RETURNING *`,
      [customer_name, product_name, status]
    );
    res.status(201).json({ success: true, order: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch("/api/orders/:id", async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  const valid = ["pending", "shipped", "delivered"];
  if (!valid.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${valid.join(", ")}` });
  }
  try {
    const { rows } = await queryPool.query(
      `UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [status, id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true, order: rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete("/api/orders/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const { rowCount } = await queryPool.query("DELETE FROM orders WHERE id = $1", [id]);
    if (rowCount === 0) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const clients = new Set();

wss.on("connection", (ws) => {
  const clientId = Date.now().toString(36);
  clients.add(ws);
  console.log(`[WS] Client connected: ${clientId} | Total: ${clients.size}`);
  ws.send(JSON.stringify({
    type: "CONNECTED",
    message: "Connected to real-time orders stream",
    clientId,
    timestamp: new Date().toISOString(),
  }));
  ws.on("close", () => {
    clients.delete(ws);
    console.log(`[WS] Client disconnected: ${clientId} | Remaining: ${clients.size}`);
  });
  ws.on("error", (err) => {
    console.error(`[WS] Client error:`, err.message);
    clients.delete(ws);
  });
});

function broadcast(payload) {
  const message = JSON.stringify(payload);
  let sent = 0;
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
      sent++;
    }
  }
  console.log(`[WS] Broadcast to ${sent}/${clients.size} client(s):`, payload.type, payload.data?.id || "");
}

async function startListener() {
  const listenerClient = new Client(DB_CONFIG);
  try {
    await listenerClient.connect();
    console.log("[PG] Listener connected to PostgreSQL");
    await listenerClient.query("LISTEN orders_changed");
    console.log("[PG] Listening on channel: orders_changed");

    listenerClient.on("notification", (msg) => {
      if (msg.channel !== "orders_changed") return;
      let payload;
      try {
        payload = JSON.parse(msg.payload);
      } catch (e) {
        console.error("[PG] Failed to parse notification payload:", msg.payload);
        return;
      }
      console.log(`[PG] Notification received: ${payload.operation} on order #${payload.data?.id}`);
      broadcast({
        type: "ORDER_CHANGE",
        operation: payload.operation,
        data:      payload.data,
        timestamp: payload.timestamp,
      });
    });

    listenerClient.on("error", async (err) => {
      console.error("[PG] Listener error:", err.message);
      await listenerClient.end().catch(() => {});
      setTimeout(startListener, 5000);
    });

    listenerClient.on("end", () => {
      console.warn("[PG] Listener connection ended. Reconnecting in 5s...");
      setTimeout(startListener, 5000);
    });

  } catch (err) {
    console.error("[PG] Failed to connect listener:", err.message);
    await listenerClient.end().catch(() => {});
    console.log("[PG] Retrying in 5 seconds...");
    setTimeout(startListener, 5000);
  }
}

server.listen(PORT, async () => {
  console.log("─".repeat(50));
  console.log(`🚀 Server running at http://localhost:${PORT}`);
  console.log(`📡 WebSocket endpoint: ws://localhost:${PORT}`);
  console.log(`📦 REST API: http://localhost:${PORT}/api/orders`);
  console.log("─".repeat(50));
  await startListener();
});

process.on("SIGINT", async () => {
  console.log("\n[SERVER] Shutting down gracefully...");
  for (const ws of clients) ws.close();
  await queryPool.end();
  server.close(() => {
    console.log("[SERVER] Closed. Bye!");
    process.exit(0);
  });
});