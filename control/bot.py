"""Telegram control for the owner and approved group members."""

import asyncio
import json
import logging
import os
import re
import secrets
import sqlite3
import time

from aiogram import Bot, Dispatcher, F, Router
from aiogram.exceptions import TelegramBadRequest, TelegramForbiddenError
from aiogram.filters import Command, CommandObject
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

OWNER_ID = int(os.environ["TELEGRAM_OWNER_ID"])
router = Router()
pending: dict[str, tuple[str, float, int, int]] = {}
operation = asyncio.Lock()


class Access:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS candidates (id INTEGER PRIMARY KEY, username TEXT UNIQUE);
            CREATE TABLE IF NOT EXISTS delegates (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE);
            CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)

    def remember(self, user_id: int, username: str | None) -> None:
        normalized = username.casefold() if username else None
        with self.db:
            self.db.execute("DELETE FROM candidates WHERE id = ? OR username = ?", (user_id, normalized))
            if normalized:
                self.db.execute("INSERT INTO candidates VALUES (?, ?)", (user_id, normalized))

    def candidate(self, username: str) -> int | None:
        row = self.db.execute("SELECT id FROM candidates WHERE username = ?", (username,)).fetchone()
        return row[0] if row else None

    def grant(self, user_id: int, username: str) -> bool:
        with self.db:
            row = self.db.execute("SELECT id FROM delegates WHERE username = ?", (username,)).fetchone()
            if row and row[0] != user_id:
                return False
            self.db.execute(
                "INSERT INTO delegates VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET username = excluded.username",
                (user_id, username),
            )
        return True

    def revoke(self, key: str) -> bool:
        with self.db:
            return self.db.execute(
                "DELETE FROM delegates WHERE username = ? OR CAST(id AS TEXT) = ?", (key, key)
            ).rowcount > 0

    def delegates(self) -> list[tuple[int, str]]:
        return self.db.execute("SELECT id, username FROM delegates ORDER BY username").fetchall()

    def group(self) -> int | None:
        row = self.db.execute("SELECT value FROM settings WHERE key = 'group'").fetchone()
        return int(row[0]) if row else None

    def bind(self, group_id: int | None) -> None:
        with self.db:
            if group_id is None:
                self.db.execute("DELETE FROM settings WHERE key = 'group'")
            else:
                self.db.execute(
                    "INSERT INTO settings VALUES ('group', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (group_id,),
                )

    def allows(self, user_id: int, chat_id: int, chat_type: str, action: str) -> bool:
        if chat_type == "private":
            return user_id == OWNER_ID and chat_id == OWNER_ID
        if chat_type not in {"group", "supergroup"} or self.group() != chat_id:
            return False
        if action not in {"start", "stop"}:
            return False
        return user_id == OWNER_ID or self.db.execute(
            "SELECT 1 FROM delegates WHERE id = ?", (user_id,)
        ).fetchone() is not None


def message_actor(message: Message) -> int | None:
    if message.sender_chat or not message.from_user or message.from_user.is_bot:
        return None
    return message.from_user.id


def allowed(message: Message, access: Access, action: str) -> bool:
    actor = message_actor(message)
    return actor is not None and access.allows(actor, message.chat.id, message.chat.type, action)


async def run_action(action: str) -> dict:
    process = await asyncio.create_subprocess_exec(
        "/usr/bin/ssh", "-F", "/opt/watch-together/ssh-config", "watch-jitsi", action,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        stdout, _ = await asyncio.wait_for(process.communicate(), 250)
    except TimeoutError:
        process.kill()
        await process.wait()
        return {"result": "failed", "message": "Управляющий сервис не ответил вовремя."}
    try:
        return json.loads(stdout)
    except ValueError:
        return {"result": "failed", "message": "Управляющий сервис недоступен."}


def owner_message(message: Message) -> bool:
    return message.chat.type == "private" and message.chat.id == OWNER_ID and message_actor(message) == OWNER_ID


def state_text(data: dict) -> str:
    occupancy = data.get("occupancy")
    resources = data["resources"]
    count = ("Конференции и участники неизвестны." if occupancy is None else
             f"Конференций {occupancy['conferences']}, участников {occupancy['participants']}.")
    idle = occupancy.get("idle_seconds") if occupancy else None
    idle_label = f"\nБез участников {idle // 60} мин {idle % 60} с." if idle else ""
    error = f"\n{data['error']}" if data.get("error") else ""
    busy = " · идёт операция" if data.get("busy") else ""
    return (
        f"Jitsi · {data['state']}{busy}\n{count}{idle_label}\n"
        f"CPU {resources['cpu']}%\n"
        f"RAM {resources['ram_mib']}/{resources['ram_total_mib']} МиБ\n"
        f"Диск {resources['disk_gib']}/{resources['disk_total_gib']} ГиБ{error}"
    )


@router.message(Command("start", "help", "panel"))
async def help_message(message: Message, access: Access) -> None:
    if message.chat.type != "private":
        return
    if owner_message(message):
        members = access.delegates()
        keyboard = InlineKeyboardMarkup(inline_keyboard=[[
            InlineKeyboardButton(text="Кто в списке", callback_data="panel:members"),
            InlineKeyboardButton(text="Как добавить", callback_data="panel:grant"),
        ]])
        await message.answer(
            f"Управление Jitsi\nГруппа: {access.group() or 'не привязана'}\n"
            f"Пользователей с доступом: {len(members)}\n\n"
            "/meet — новая встреча\n/status — состояние\n/stop — остановка\n/restart — перезапуск\n"
            "/add @username — выдать доступ\n/remove @username — отозвать доступ\n"
            "/unbind — отвязать группу",
            reply_markup=keyboard,
        )
        return
    if message_actor(message) is not None and message.from_user:
        username = message.from_user.username
        access.remember(message.from_user.id, username)
        if username:
            await message.answer(f"Передай владельцу свой ник @{username}. Он сможет выдать доступ к Jitsi.")
        else:
            await message.answer("Укажи @username в Telegram и снова нажми /start.")


@router.callback_query(F.data.in_({"panel:members", "panel:grant"}))
async def owner_panel(query: CallbackQuery, access: Access) -> None:
    if (
        query.from_user.id != OWNER_ID
        or not isinstance(query.message, Message)
        or query.message.chat.type != "private"
        or query.message.chat.id != OWNER_ID
    ):
        await query.answer()
        return
    await query.answer()
    if query.data == "panel:grant":
        await query.message.answer("Попроси человека нажать /start в личке с ботом. Затем отправь /add @username.")
        return
    delegates = access.delegates()
    if not delegates:
        await query.message.answer("Список пуст.")
        return
    for start in range(0, len(delegates), 50):
        lines = [f"@{username} · {user_id}" for user_id, username in delegates[start:start + 50]]
        await query.message.answer("\n".join(lines))


@router.message(Command("add"))
async def grant_access(message: Message, command: CommandObject, bot: Bot, access: Access) -> None:
    if not owner_message(message):
        return
    handle = (command.args or "").strip().casefold()
    if not re.fullmatch(r"@[a-z0-9_]{1,32}", handle):
        await message.answer("Формат: /add @username")
        return
    username = handle[1:]
    user_id = access.candidate(username)
    if user_id is None:
        await message.answer("Попроси этого человека нажать /start в личке с ботом и повтори команду.")
        return
    try:
        private = await bot.get_chat(user_id)
    except (TelegramBadRequest, TelegramForbiddenError):
        await message.answer("Telegram не подтвердил аккаунт. Попроси человека ещё раз открыть бота.")
        return
    if private.type != "private" or not private.username or private.username.casefold() != username:
        await message.answer("Этот пользователь сменил ник. Попроси его снова нажать /start и прислать текущий ник.")
        return
    if not access.grant(user_id, username):
        await message.answer("Этот ник уже есть в списке под другим ID. Сначала отзови старый доступ.")
        return
    await message.answer(f"@{username} может запускать и останавливать Jitsi в привязанной группе.")


@router.message(Command("remove"))
async def revoke_access(message: Message, command: CommandObject, access: Access) -> None:
    if owner_message(message):
        key = (command.args or "").strip().casefold().removeprefix("@")
        removed = access.revoke(key)
        await message.answer("Доступ отозван." if removed else "В списке нет такого ника или ID.")


@router.message(Command("bind"))
async def bind_group(message: Message, access: Access) -> None:
    if message_actor(message) == OWNER_ID and message.chat.type in {"group", "supergroup"}:
        access.bind(message.chat.id)
        await message.answer("Эта группа привязана. Команды Jitsi доступны пользователям из списка владельца.")


@router.message(Command("unbind"))
async def unbind_group(message: Message, access: Access) -> None:
    if owner_message(message):
        access.bind(None)
        await message.answer("Группа отвязана.")


@router.message(Command("status"))
async def show_status(message: Message, access: Access) -> None:
    if not allowed(message, access, "status"):
        return
    data = await run_action("status")
    await message.answer(state_text(data) if "resources" in data else data["message"])


@router.message(Command("meet", "stop", "restart"))
async def manage(message: Message, command: CommandObject, access: Access) -> None:
    actor = message_actor(message)
    if actor is None:
        return
    action = {"meet": "start", "stop": "stop", "restart": "restart"}[command.command]
    if not access.allows(actor, message.chat.id, message.chat.type, action):
        return
    if operation.locked():
        await message.answer("Выполняется другая команда. Попробуй чуть позже.")
        return
    async with operation:
        pending.clear()
        if action == "start":
            await message.answer("Проверяю готовность Jitsi…")
        data = await run_action(action)
        if data.get("result") == "confirmation-required":
            token = secrets.token_urlsafe(12)
            pending[token] = (action, time.monotonic() + 120, actor, message.chat.id)
            keyboard = InlineKeyboardMarkup(inline_keyboard=[[
                InlineKeyboardButton(text="Подтвердить", callback_data=f"confirm:{token}"),
                InlineKeyboardButton(text="Отмена", callback_data=f"cancel:{token}"),
            ]])
            await message.answer(
                f"{data['message']} Команда может прервать звонки. Подтвердите в течение двух минут.",
                reply_markup=keyboard,
            )
        elif data.get("url"):
            await message.answer(data["url"], link_preview_options={"is_disabled": True})
        else:
            await message.answer(data.get("message") or f"Jitsi · {data['state']}")


@router.callback_query(F.data.regexp(r"^(confirm|cancel):[A-Za-z0-9_-]+$"))
async def confirmation(query: CallbackQuery, access: Access) -> None:
    if not isinstance(query.message, Message) or not query.data:
        await query.answer()
        return
    intent, token = query.data.split(":", 1)
    entry = pending.get(token)
    if not entry or time.monotonic() > entry[1]:
        await query.answer("Подтверждение истекло.", show_alert=True)
        return
    action, _, actor, chat_id = entry
    if (actor, chat_id) != (query.from_user.id, query.message.chat.id):
        await query.answer("Подтверждение доступно тому, кто вызвал команду.", show_alert=True)
        return
    pending.pop(token, None)
    await query.answer()
    await query.message.edit_reply_markup()
    if intent == "cancel":
        await query.message.answer("Команда отменена.")
        return
    if operation.locked():
        await query.message.answer("Выполняется другая команда. Повторите команду при необходимости.")
        return
    async with operation:
        if not access.allows(actor, chat_id, query.message.chat.type, action):
            await query.message.answer("Доступ к команде отозван.")
            return
        data = await run_action(f"{action}-confirmed")
        await query.message.answer(data.get("message") or f"Jitsi · {data['state']}")


async def main() -> None:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    access = Access(os.path.join(os.environ["STATE_DIRECTORY"], "access.sqlite3"))
    dispatcher = Dispatcher(access=access)
    dispatcher.include_router(router)
    async with Bot(os.environ["TELEGRAM_BOT_TOKEN"]) as bot:
        await bot.delete_webhook(drop_pending_updates=True)
        await dispatcher.start_polling(bot, allowed_updates=dispatcher.resolve_used_update_types())


if __name__ == "__main__":
    asyncio.run(main())
