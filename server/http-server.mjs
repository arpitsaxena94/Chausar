import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { RoomManager } from "./room-manager.mjs";

const MAX_BODY_BYTES = 8 * 1024;
const allowedOrigin = process.env.CORS_ORIGIN || "";

function sendJson(response, status, data) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw Object.assign(new Error("request body too large"), { status: 413 });
  }
  if (!body) return {};
  try { return JSON.parse(body); }
  catch { throw Object.assign(new Error("invalid JSON body"), { status: 400 }); }
}

function errorStatus(error) {
  if (/not found/.test(error.message)) return 404;
  if (/credentials|token/.test(error.message)) return 401;
  if (/full|accepting|host|at least|already/.test(error.message)) return 409;
  if (/capacity/.test(error.message)) return 400;
  if (/expired/.test(error.message)) return 410;
  return error.status || 400;
}

export function createGameServer({ roomManager = new RoomManager() } = {}) {
  const clients = new Map();
  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin && allowedOrigin && origin !== allowedOrigin) return sendJson(response, 403, { error: "origin not allowed" });
    if (origin) response.setHeader("access-control-allow-origin", allowedOrigin || origin);
    response.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
    response.setHeader("access-control-allow-headers", "content-type");
    if (request.method === "OPTIONS") { response.writeHead(204); return response.end(); }
    const url = new URL(request.url || "/", "http://localhost");
    try {
      if (request.method === "GET" && url.pathname === "/health") return sendJson(response, 200, { status: "ok" });
      if (request.method === "POST" && url.pathname === "/api/rooms") {
        const body = await readJson(request);
        const result = roomManager.createRoom({ displayName: body.displayName, capacity: body.capacity ?? 4 });
        return sendJson(response, 201, result);
      }
      const join = url.pathname.match(/^\/api\/rooms\/([A-Fa-f0-9]{8})\/join$/);
      if (request.method === "POST" && join) {
        const body = await readJson(request);
        const result = roomManager.joinRoom(join[1], { displayName: body.displayName });
        broadcast(join[1], { type: "ROOM_STATE", room: result.room });
        return sendJson(response, 200, result);
      }
      const start = url.pathname.match(/^\/api\/rooms\/([A-Fa-f0-9]{8})\/start$/);
      if (request.method === "POST" && start) {
        const body = await readJson(request);
        const room = roomManager.startRoom(start[1], body.seatId, body.token);
        broadcast(start[1], { type: "ROOM_STATE", room });
        return sendJson(response, 200, { room });
      }
      return sendJson(response, 404, { error: "route not found" });
    } catch (error) {
      return sendJson(response, errorStatus(error), { error: error.message });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url || "/", "http://localhost");
    const match = url.pathname.match(/^\/ws\/rooms\/([A-Fa-f0-9]{8})$/);
    const origin = request.headers.origin;
    if (!match || (origin && allowedOrigin && origin !== allowedOrigin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    const seatId = url.searchParams.get("seatId");
    const token = url.searchParams.get("token");
    try {
      const auth = roomManager.authenticateSeat(match[1], seatId, token);
      wss.handleUpgrade(request, socket, head, ws => {
        ws.roomCode = match[1].toUpperCase();
        ws.seatId = seatId;
        ws.send(JSON.stringify({ type: "ROOM_STATE", room: auth.room, self: auth.seat }));
        if (!clients.has(ws.roomCode)) clients.set(ws.roomCode, new Set());
        clients.get(ws.roomCode).add(ws);
        ws.on("message", raw => {
          let message;
          try { message = JSON.parse(raw.toString()); } catch { ws.close(1007, "invalid JSON"); return; }
          if (message?.type === "PING") ws.send(JSON.stringify({ type: "PONG", at: Date.now() }));
          else ws.send(JSON.stringify({ type: "ERROR", error: "unsupported event; game actions are not enabled yet" }));
        });
        ws.on("close", () => {
          const group = clients.get(ws.roomCode);
          group?.delete(ws);
          if (group?.size === 0) clients.delete(ws.roomCode);
        });
      });
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
    }
  });

  function broadcast(code, event) {
    for (const client of clients.get(String(code).toUpperCase()) || []) {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(event));
    }
  }

  return { server, wss, roomManager };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { server } = createGameServer();
  const port = Number(process.env.PORT || 10000);
  server.listen(port, "0.0.0.0", () => process.stdout.write("Chausar game API listening on " + port + "\n"));
}
