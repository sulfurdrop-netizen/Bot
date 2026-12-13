# Telegram bot

Небольшой бот отвечает на команды `/start` и `/добыть`. Он умеет работать локально через polling или на Cloudflare Workers через webhook.

## Локальный запуск в Windows

1. Установите Python 3.
2. Скопируйте `.env.example` в `.env` и задайте `TELEGRAM_BOT_TOKEN`.
3. Запустите `py bot.py`.

Локальный режим использует long polling и работает, пока процесс запущен. Для остановки нажмите `Ctrl+C`.

## Хостинг на Cloudflare Workers и D1

Worker запускается только при входящем обновлении: без polling, cron, фоновых процессов и сторонних runtime-библиотек. Ответ на `/start` отправляется прямо в ответе webhook. После нажатия кнопки сообщение профиля редактируется через `editMessageText`, новое сообщение не создаётся. Чтобы Telegram сразу снимал индикатор нажатия, Worker отправляет `answerCallbackQuery` в фоне; для этого нужен секрет `TELEGRAM_BOT_TOKEN` в настройках Worker.

База D1 `telegram-bot-db` привязана к Worker как `DB`. Таблица `bot_users` использует Telegram user ID как первичный ключ, а баланс хранится в `state_json`. Начисление монеты и чтение баланса объединены в один D1 batch. ID последнего обработанного нажатия хранится в состоянии пользователя, чтобы повторная доставка того же callback не начислила монету повторно. Обычные сообщения и неизвестные команды не обращаются к базе; текст сообщений и данные профиля Telegram не сохраняются.

В `wrangler.jsonc` указаны ID базы и папка миграций. Начальная схема находится в `cloudflare/migrations/0001_create_bot_users.sql` и уже применена к текущей базе Cloudflare. При создании базы в другом аккаунте замените ID базы в конфигурации и примените миграции командой `npx wrangler d1 migrations apply telegram-bot-db --remote`. Миграции базы нужно применять отдельно от `npx wrangler deploy`.

1. В Cloudflare подключите репозиторий `sulfurdrop-netizen/Bot`, ветку `main`. Конфигурация находится в `wrangler.jsonc`; Git-интеграция развертывает новые коммиты автоматически.
2. Добавьте в Worker секреты `TELEGRAM_WEBHOOK_SECRET` и `TELEGRAM_BOT_TOKEN` в **Settings → Variables and Secrets**.
3. В локальном `.env` укажите `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_URL` (адрес Worker с путём `/webhook`) и то же значение `TELEGRAM_WEBHOOK_SECRET`.
4. После изменений набора обновлений webhook запустите `py set_webhook.py` один раз.

Скрипт регистрирует обновления `message` и `callback_query` и ставит `max_connections=1`, чтобы обрабатывать их последовательно. Токен бота нужен локальному скрипту регистрации и как секрет Worker — только для фонового `answerCallbackQuery`; он не попадает в Git. Секрет webhook должен состоять из 1–256 символов: латинских букв, цифр, `_` или `-`. Файлы `.env` и `.dev.vars` исключены из Git.

Webhook и long polling использовать одновременно нельзя. Если webhook зарегистрирован, Telegram не отдаёт обновления через `getUpdates`.
