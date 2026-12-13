# Telegram bot

Небольшой бот отвечает на команды `/start` и `/добыть`. Он умеет работать локально через polling или на Cloudflare Workers через webhook.

## Локальный запуск в Windows

1. Установите Python 3.
2. Скопируйте `.env.example` в `.env` и задайте `TELEGRAM_BOT_TOKEN`.
3. Запустите `py bot.py`.

Локальный режим использует long polling и работает, пока процесс запущен. Для остановки нажмите `Ctrl+C`.

## Хостинг на Cloudflare Workers и D1

Worker запускается только при входящем обновлении: без polling, cron, фоновых процессов и сторонних runtime-библиотек. Для известных команд ответ `sendMessage` передаётся прямо в ответе webhook, поэтому Worker не делает отдельный HTTP-запрос к Telegram Bot API.

База D1 `telegram-bot-db` привязана к Worker как `DB`. Таблица `bot_users` использует Telegram user ID как первичный ключ. Поле `state_json` предназначено для состояния каждого пользователя. Команда `/start` в личном чате создаёт запись только при первом запуске; повторные вызовы сохраняют существующую запись. Обычные сообщения и неизвестные команды не обращаются к базе, текст сообщений и данные профиля Telegram не сохраняются.

В `wrangler.jsonc` указаны ID базы и папка миграций. Начальная схема находится в `cloudflare/migrations/0001_create_bot_users.sql`. Она уже применена к текущей базе Cloudflare. При создании базы в другом аккаунте замените ID базы в конфигурации и примените миграции командой `npx wrangler d1 migrations apply telegram-bot-db --remote`. Миграции базы нужно применять отдельно от `npx wrangler deploy`.

1. В Cloudflare откройте **Workers & Pages → Create application → GitHub** и подключите репозиторий `sulfurdrop-netizen/Bot`, ветку `main`. Конфигурация находится в `wrangler.jsonc`; Git-интеграция развертывает новые коммиты автоматически.
2. Добавьте в Worker секрет `TELEGRAM_WEBHOOK_SECRET` в **Settings → Variables and Secrets**.
3. В локальном `.env` заполните `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_URL` (URL Worker с путём `/webhook`) и такое же значение `TELEGRAM_WEBHOOK_SECRET`.
4. Остановите локальный `bot.py` и запустите `py set_webhook.py` один раз.

Скрипт регистрирует только обновления `message` и ставит `max_connections=1`, чтобы обрабатывать их последовательно. Токен бота нужен только локальному скрипту регистрации и не хранится в Worker. Секрет webhook должен состоять из 1–256 символов: латинских букв, цифр, `_` или `-`. Файлы `.env` и `.dev.vars` исключены из Git.

Webhook и long polling использовать одновременно нельзя. Если webhook зарегистрирован, Telegram не отдаёт обновления через `getUpdates`.
