from __future__ import annotations

import asyncio
import os
import sqlite3
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field


DATABASE_PATH = Path(os.getenv("BROWSERSYNC_DB", "./data/browsersync.sqlite3"))


class HistoryEventIn(BaseModel):
    url: str = Field(min_length=1, max_length=8192)
    title: str = Field(default="", max_length=4096)
    visited_at: int = Field(gt=0)


class HistoryEvent(BaseModel):
    event_id: int
    device_id: str
    url: str
    title: str
    visited_at: int


@dataclass(eq=False)
class Client:
    websocket: WebSocket
    device_id: str


class EventStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.lock = asyncio.Lock()

    async def initialize(self) -> None:
        await asyncio.to_thread(self._initialize)

    def _initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(self.path) as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS history_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    device_id TEXT NOT NULL,
                    url TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT '',
                    visited_at INTEGER NOT NULL,
                    created_at INTEGER NOT NULL DEFAULT (unixepoch())
                )
                """
            )
            connection.commit()

    async def add(self, event: HistoryEventIn, device_id: str) -> HistoryEvent:
        async with self.lock:
            return await asyncio.to_thread(self._add, event, device_id)

    def _add(self, event: HistoryEventIn, device_id: str) -> HistoryEvent:
        with sqlite3.connect(self.path) as connection:
            cursor = connection.execute(
                "INSERT INTO history_events (device_id, url, title, visited_at) VALUES (?, ?, ?, ?)",
                (device_id, event.url, event.title, event.visited_at),
            )
            return HistoryEvent(
                event_id=cursor.lastrowid,
                device_id=device_id,
                url=event.url,
                title=event.title,
                visited_at=event.visited_at,
            )

    async def after(self, event_id: int) -> list[HistoryEvent]:
        async with self.lock:
            return await asyncio.to_thread(self._after, event_id)

    def _after(self, event_id: int) -> list[HistoryEvent]:
        with sqlite3.connect(self.path) as connection:
            rows = connection.execute(
                "SELECT id, device_id, url, title, visited_at FROM history_events WHERE id > ? ORDER BY id",
                (event_id,),
            ).fetchall()
        return [
            HistoryEvent(
                event_id=row[0],
                device_id=row[1],
                url=row[2],
                title=row[3],
                visited_at=row[4],
            )
            for row in rows
        ]


store = EventStore(DATABASE_PATH)
clients: set[Client] = set()


@asynccontextmanager
async def lifespan(_: FastAPI):
    await store.initialize()
    yield


app = FastAPI(title="BrowserSync API", lifespan=lifespan)


def require_device_id(device_id: str | None) -> str:
    if not device_id or len(device_id) > 128:
        raise HTTPException(status_code=400, detail="X-Device-ID is required")
    return device_id


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/events", response_model=HistoryEvent, status_code=201)
async def create_event(
    event: HistoryEventIn,
    device_id: Annotated[str | None, Header(alias="X-Device-ID")] = None,
) -> HistoryEvent:
    source_device = require_device_id(device_id)
    saved_event = await store.add(event, source_device)
    message = saved_event.model_dump_json()
    disconnected: list[Client] = []
    for client in tuple(clients):
        if client.device_id == source_device:
            continue
        try:
            await client.websocket.send_text(message)
        except Exception:
            disconnected.append(client)
    for client in disconnected:
        clients.discard(client)
    return saved_event


@app.websocket("/ws")
async def events_socket(
    websocket: WebSocket,
    device_id: str = Query(min_length=1, max_length=128),
    since_id: int = Query(default=0, ge=0),
) -> None:
    await websocket.accept()
    client = Client(websocket, device_id)
    clients.add(client)
    try:
        # Reenvia eventos antigos deste ponto antes de aguardar eventos novos.
        for event in await store.after(since_id):
            if event.device_id != device_id:
                await websocket.send_text(event.model_dump_json())
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(client)