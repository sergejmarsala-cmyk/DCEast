# WMS HR & Payroll — Облачный табель и расчёт ЗП

## Структура проекта
- `index.html` — основной интерфейс приложения с защитой целостности внешних скриптов (SRI).
- `css/styles.css` — стили таблицы, закреплённые колонки и анимация live-обновлений от других пользователей.
- `js/config.js` — конфигурация Firebase, константы ролей и начальные склады.
- `js/security.js` — защита от XSS (`escapeHTML`), санитизация чисел и проверка ролей (RBAC).
- `js/payroll.js` — чистый расчётный модуль (вычет обеда >7ч, переработки, больничные по стажу/ручному %, ставки на часть месяца).
- `js/sync.js` — движок синхронизации в реальном времени (Firebase Firestore `onSnapshot` + `BroadcastChannel` для локальных вкладок).
- `js/import-export.js` — импорт из Power BI (`.xlsx`, `.csv`, `.json`) и экспорт ведомости.
- `js/app.js` — контроллер UI.
- `firestore.rules` — правила безопасности для Firebase Firestore.

## Развёртывание на GitHub Pages с онлайн-синхронизацией
1. Загрузите содержимое этой папки в репозиторий на GitHub.
2. В настройках репозитория откройте **Settings → Pages** и выберите ветку `main` (`/root`).
3. Для мгновенной синхронизации между всеми пользователями создайте бесплатный проект в [Firebase Console](https://console.firebase.google.com/), включите **Authentication (Email/Password)** и **Firestore Database**, затем вставьте ключи в `js/config.js`.
