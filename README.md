# Telegram bot

Бот отвечает на команды:

- `/start` → `Привет!`
- `/добыть` → `Пока не доступно`

## Локальный запуск в Windows

1. Установите Python 3.
2. Скопируйте `.env.example` в `.env` и задайте `TELEGRAM_BOT_TOKEN`.
3. Запустите `py bot.py`.

Локальный режим использует long polling. Оставьте PowerShell открытым, пока бот работает; остановка — `Ctrl+C`.

## Развёртывание на Vercel

Для Vercel используется webhook: функция вызывается только при входящем сообщении. Постоянного процесса, polling-цикла, cron-задач, сторонних библиотек и базы данных нет. На обычный текст функция отвечает без обращения к Telegram API.

1. Импортируйте репозиторий `sulfurdrop-netizen/Bot` в Vercel.
2. Добавьте переменные окружения для Production: `TELEGRAM_BOT_TOKEN` и `TELEGRAM_WEBHOOK_SECRET`.
3. Разверните проект. Webhook endpoint будет `https://<имя-проекта>.vercel.app/api/webhook`.
4. В локальном `.env` задайте `TELEGRAM_WEBHOOK_URL` на этот endpoint и то же значение `TELEGRAM_WEBHOOK_SECRET`, что в Vercel.
5. Остановите локальный `bot.py` и выполните `py set_webhook.py`, чтобы зарегистрировать endpoint в Telegram.

Секрет вебхука должен содержать 1–256 символов из латиницы, цифр, `_` и `-`. `.env` исключён из Git. Режимы webhook и long polling взаимоисключающие: пока webhook зарегистрирован, `getUpdates` использовать нельзя.

Если меняете команды или логику ответа, изменения в `bot_core.py` используются обоими режимами.