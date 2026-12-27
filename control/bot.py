"""Private Telegram control interface."""

import asyncio
import json
import logging
import os
import secrets
import time

from aiogram import Bot, Dispatcher, F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

OWNER_ID = int(os.environ["TELEGRAM_OWNER_ID"])
router = Router()
pending: dict[str, tuple[str, float]] = {}
operation = asyncio.Lock()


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
    return bool(message.chat.type == "private" and message.from_user and message.from_user.id == OWNER_ID)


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


@router.message(Command("start", "help"))
async def help_message(message: Message) -> None:
    if owner_message(message):
        await message.answer("/meet — новая встреча\n/status — состояние\n/stop — остановка\n/restart — перезапуск")


@router.message(Command("status"))
async def show_status(message: Message) -> None:
    if not owner_message(message):
        return
    data = await run_action("status")
    await message.answer(state_text(data) if "resources" in data else data["message"])


@router.message(Command("meet", "stop", "restart"))
async def manage(message: Message) -> None:
    if not owner_message(message) or not message.text:
        return
    cmd = message.text.split(maxsplit=1)[0].split("@")[0]
    action = {"/meet": "start", "/stop": "stop", "/restart": "restart"}[cmd]
    if operation.locked():
        await message.answer("Выполняется другая команда. Состояние доступно через /status.")
        return
    async with operation:
        pending.clear()
        if action == "start":
            await message.answer("Проверяю готовность Jitsi…")
        data = await run_action(action)
        if data.get("result") == "confirmation-required":
            token = secrets.token_urlsafe(12)
            pending[token] = (action, time.monotonic() + 120)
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
async def confirmation(query: CallbackQuery) -> None:
    if query.from_user.id != OWNER_ID or not isinstance(query.message, Message):
        await query.answer()
        return
    if query.message.chat.type != "private" or query.message.chat.id != OWNER_ID or not query.data:
        await query.answer()
        return
    intent, token = query.data.split(":", 1)
    entry = pending.pop(token, None)
    if not entry or time.monotonic() > entry[1]:
        await query.answer("Подтверждение истекло.", show_alert=True)
        return
    await query.answer()
    await query.message.edit_reply_markup()
    if intent == "cancel":
        await query.message.answer("Команда отменена.")
        return
    if operation.locked():
        await query.message.answer("Выполняется другая команда. Повторите команду при необходимости.")
        return
    async with operation:
        data = await run_action(f"{entry[0]}-confirmed")
        await query.message.answer(data.get("message") or f"Jitsi · {data['state']}")


async def main() -> None:
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    dispatcher = Dispatcher()
    dispatcher.include_router(router)
    async with Bot(os.environ["TELEGRAM_BOT_TOKEN"]) as bot:
        await bot.delete_webhook(drop_pending_updates=True)
        await dispatcher.start_polling(bot, allowed_updates=dispatcher.resolve_used_update_types())


if __name__ == "__main__":
    asyncio.run(main())
