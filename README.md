# Real-Time Orders — DB Change Notification System

A production-quality backend service that pushes database changes to all connected clients **instantly** — no polling. Built with PostgreSQL `LISTEN/NOTIFY`, Node.js, and WebSockets.

---

## Architecture

```
┌─────────────────┐     TRIGGER fires     ┌──────────────────────┐
│   PostgreSQL    │  ──────────────────►  │  notify_orders_change│
│  orders table   │     on INSERT/        │  (PL/pgSQL function) │
│                 │     UPDATE/DELETE     └──────────┬───────────┘
└─────────────────┘                                  │
                                              pg_notify('orders_changed', payload)
                                                       │
                         ┌─────────────────────────────▼────────────────────────┐
                         │              Node.js Backend (server.js)             │
                         │                                                      │
                         │  ┌─────────────────┐    ┌────────────────────────┐  │
                         │  │  pg.Client       │    │  WebSocket Server (ws) │  │
                         │  │  LISTEN on       │───►│  broadcast() to all    │  │
                         │  │  orders_changed  │    │  connected clients     │  │
                         │  └─────────────────┘    └────────────┬───────────┘  │
                         │                                       │              │
                         │  Express REST API (/api/orders)       │              │
                         │  for initial hydration                │              │
                         └───────────────────────────────────────┼──────────────┘
                                                                 │
                                              WebSocket push (ws://)
                                                                 │
                         ┌───────────────────────────────────────▼──────────────┐
                         │           Browser Client (client/index.html)         │
                         │  • Fetches all orders on load (REST, once)           │
                         │  • Listens on WS for INSERT / UPDATE / DELETE events │
                         │  • Updates the UI: adds, replaces, or fades rows     │
                         │  • Live event log, status stats, action buttons      │
                         └──────────────────────────────────────────────────────┘
```

### Why this approach?

| Method | Latency | Server load | Complexity |
|---|---|---|---|
| **Client polling** | High (interval-based) | High (many DB queries) | Low |
| **Server-Sent Events** | Low | Low | Medium |
| **WebSocket + LISTEN/NOTIFY** ✓ | Near-zero | Very low | Medium |
| Long polling | Medium | Medium | Medium |

PostgreSQL's `LISTEN/NOTIFY` is built-in, reliable, and transactional — the notification fires only when the transaction commits, so clients never see phantom changes from rolled-back transactions. WebSockets give us a persistent, bidirectional, low-overhead channel for pushing those events to clients.

---

## Prerequisites

- **Node.js** 18+ 
- **PostgreSQL** 13+
- npm

---

## Setup & Run

### 1. Create the database

```bash
psql -U postgres -c "CREATE DATABASE ordersdb;"
psql -U postgres -d ordersdb -f db/setup.sql
```

### 2. Configure environment

```bash
cd backend
cp .env.example .env   # Edit DB credentials if needed
```

`.env` defaults:
```
DB_HOST=localhost
DB_PORT=5432
DB_NAME=ordersdb
DB_USER=postgres
DB_PASSWORD=your_password_here
PORT=3000
```

### 3. Install dependencies and start

```bash
cd backend
npm install
npm start
```

### 4. Open the live dashboard

Navigate to **http://localhost:3000** in your browser.

Open multiple tabs — all tabs receive the same real-time updates simultaneously.

---

## Testing Real-Time Updates

### From the browser UI
- Click **+ Add Order** or **⚡ Random Order** to insert
- Use the **Pending / Ship / Deliver** row buttons to update status
- Use **✕** to delete

### From psql directly (proves no client involvement needed)

```sql
-- Connect to the DB
psql -U postgres -d ordersdb

-- Insert a new order
INSERT INTO orders (customer_name, product_name, status)
VALUES ('Direct DB Insert', 'Test Product', 'pending');

-- Update a status
UPDATE orders SET status = 'shipped', updated_at = NOW() WHERE id = 1;

-- Delete
DELETE FROM orders WHERE id = 1;
```

Watch the browser update **instantly** with no page refresh.

---

## Project Structure

```
realtime-orders/
├── backend/
│   ├── server.js       # Main server: Express + pg LISTEN + WebSocket
│   ├── .env.example    # DB credentials template (copy to .env and set password)
│   └── package.json
├── client/
│   └── index.html      # Browser dashboard (served by Express)
├── db/
│   └── setup.sql       # Schema + trigger + seed data
└── README.md
```

---

## Key Design Decisions

### Dedicated pg.Client for LISTEN
The `pg.Pool` recycles connections and is unsuitable for persistent LISTEN sessions. A single `pg.Client` is kept alive exclusively for notifications. If it disconnects, the server retries automatically every 5 seconds.

### Trigger fires AFTER commit
The `AFTER INSERT OR UPDATE OR DELETE` trigger ensures the notification is sent only after the transaction commits. Clients will never receive a notification for a change that was rolled back.

### Broadcast, not targeted push
All connected clients receive all changes. For a production multi-tenant system you would add a room/channel abstraction to route updates only to relevant subscribers.

### Initial hydration via REST, updates via WebSocket
On page load the client does one REST `GET /api/orders` call to hydrate the table. All subsequent updates come through WebSocket — zero polling after the initial load.

### Payload size
PostgreSQL NOTIFY has an 8KB payload limit. Each order row is ~200 bytes as JSON — well within limits. For tables with very wide rows, you would notify only the row ID and let the backend fetch the full record.

---

## WebSocket Message Format

**Server → Client on DB change:**
```json
{
  "type": "ORDER_CHANGE",
  "operation": "INSERT",
  "data": {
    "id": 6,
    "customer_name": "Palash J",
    "product_name": "Mechanical Keyboard",
    "status": "pending",
    "updated_at": "2025-01-15T12:34:56.789Z"
  },
  "timestamp": "2025-01-15T12:34:56.789Z"
}
```

`operation` is one of: `INSERT` | `UPDATE` | `DELETE`

---

## Scalability Notes

- **Multiple backend instances**: Replace direct WS broadcast with a Redis Pub/Sub layer. Each backend subscribes to Redis; one backend receives the PG notification and publishes to Redis; all backends broadcast to their local clients.
- **Authentication**: Add JWT verification in the WS `upgrade` handler before accepting connections.
- **Payload filtering**: Add channel namespacing so clients subscribe to specific order subsets (e.g., by region or customer).
