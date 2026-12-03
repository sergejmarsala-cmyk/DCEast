/**
 * Конфигурация приложения и облачной синхронизации (Firebase Firestore + Auth).
 * Чтобы включить онлайн-синхронизацию между всеми пользователями на GitHub Pages,
 * вставьте свои ключи из Firebase Console в объект FIREBASE_CONFIG.
 */
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyD17FCDk-vfwiED_nIEcMZeaL_otHw1rQ0",
    authDomain: "dceast-8215f.firebaseapp.com",
    projectId: "dceast-8215f",
    storageBucket: "dceast-8215f.firebasestorage.app",
    messagingSenderId: "115353072573",
    appId: "1:115353072573:web:8baacc46315d094e7118d4",
    measurementId: "G-3MLJ01D3HX"
};

export const IS_CLOUD_ENABLED = Boolean(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId);

export const STORAGE_KEY = 'wms_hr_payroll_state_v3';
export const SESSION_KEY = 'wms_hr_payroll_session_v3';
export const THEME_KEY = 'wms_hr_payroll_theme_v1';
export const SYNC_CHANNEL_NAME = 'wms_hr_payroll_live_sync_v3';

export const ROLE_LABELS = {
  admin: 'Администратор',
  manager: 'Руководитель',
  shift_lead: 'Ст. смены',
  user: 'Пользователь'
};

export const ROLE_BADGE_CLASSES = {
  admin: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300',
  manager: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300',
  shift_lead: 'bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300',
  user: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
};

export const DEFAULT_WAREHOUSES = [
  {
    id: 'wh_kharkiv',
    name: 'Харьков основной',
    departments: ['Администрация', 'Приёмка/размещение', 'Скан/Сборка/Упаковка', 'Консолидация', 'Отдел возвратов']
  },
  {
    id: 'wh_kyiv_left',
    name: 'Киев левый',
    departments: ['Администрация', 'Приёмка/размещение', 'Скан/Сборка/Упаковка', 'Консолидация']
  },
  {
    id: 'wh_kyiv_right',
    name: 'Киев правый',
    departments: ['Администрация', 'Приёмка/размещение', 'Скан/Сборка/Упаковка', 'Консолидация']
  }
];
