# Учёт коммунальных начислений

Веб-приложение для ведения истории коммунальных начислений по объектам недвижимости.

- Добавляйте начисления вручную или загружайте PDF-квитанции.
- Сравнивайте суммы по месяцам и видам услуг.
- Приглашайте пользователей к объекту по коду с правом просмотра или редактирования.

Приложение читает текстовые PDF и распознаёт сканы на сервере с помощью RapidOCR. Перед сохранением можно проверить и поправить период, сумму и разбивку по услугам.

## Локальный запуск

Понадобятся Python 3.12, `uv`, Node.js с `npm` и Docker с Compose. В CI используется Node.js 24.

При первом запуске скопируйте примеры настроек из корня проекта.

```powershell
Copy-Item .env.example .env
Copy-Item backend/.env.example backend/.env
```

В корневом `.env` укажите `POSTGRES_PORT=5433`. Этот порт уже указан в примере `UMS_DATABASE_URL` для бэкенда. Если меняете порт или учётные данные PostgreSQL, обновите их в обоих файлах. В `backend/.env` задайте собственный случайный `UMS_JWT_SECRET` длиной от 32 символов.

Запустите PostgreSQL, примените миграции и поднимите API.

```powershell
docker compose up -d --wait db
cd backend
uv run --locked alembic upgrade head
uv run --locked uvicorn app.main:app --reload --host 127.0.0.1 --port 8765
```

В другом терминале из корня проекта запустите фронтенд.

```powershell
cd frontend
npm ci
npm run dev
```


## Стек и тесты

Бэкенд использует FastAPI, SQLAlchemy, Alembic и PostgreSQL. Фронтенд написан на React и TypeScript и собирается через Vite.

GitHub Actions запускает тесты обеих частей, проверяет миграции и сборку фронтенда. Локально тесты запускаются командами `uv run pytest` в `backend` и `npm test` в `frontend`.
