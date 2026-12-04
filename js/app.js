/**
 * Главный контроллер приложения WMS HR & Payroll.
 * Управляет состоянием, рендером табеля, настройками и live-обновлениями.
 */
import {
  DEFAULT_WAREHOUSES,
  IS_CLOUD_ENABLED,
  ROLE_BADGE_CLASSES,
  ROLE_LABELS,
  SESSION_KEY,
  STORAGE_KEY,
  THEME_KEY
} from './config.js';
import {
  canAccessSettings,
  canUserCloseMonth,
  canUserEditMoneyAdjustments,
  canUserEditScheduleForEmployee,
  canUserSeePayroll,
  escapeHTML,
  isDepartmentMonthClosed,
  isEmployeeInManagerScope,
  normalizeUser,
  sanitizeNumber
} from './security.js';
import {
  calculateEmployeePayroll,
  calculateNetHours,
  getEffectiveHourlyRateForDay,
  getSickLeavePercent,
  getTenureSickLeavePercent
} from './payroll.js';
import { RealtimeSyncEngine } from './sync.js';
import {
  buildExportDataset,
  exportPayrollToCSV,
  extractLastFirstKey,
  parsePowerBIDate,
  parsePowerBIHours,
  renderImportPreviewRows
} from './import-export.js';
import {
  getAuth,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  collection,
  query,
  where,
  getDocs
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';

// =========================================================================
// INITIAL DATA & STATE
// =========================================================================
function buildInitialEmployees() {
  const specs = [
    { wh: 'wh_kharkiv', dept: 'Администрация', name: 'Коваленко Александр Петрович', payType: 'salary', rate: 34000, tenure: 4.5 },
    { wh: 'wh_kharkiv', dept: 'Администрация', name: 'Мельник Ирина Сергеевна', payType: 'salary', rate: 28000, tenure: 2.5 },
    { wh: 'wh_kharkiv', dept: 'Приёмка/размещение', name: 'Ткаченко Андрей Николаевич', payType: 'hourly', rate: 135, tenure: 3.2 },
    { wh: 'wh_kharkiv', dept: 'Скан/Сборка/Упаковка', name: 'Савченко Наталья Владимировна', payType: 'hourly', rate: 130, tenure: 2.2 },
    { wh: 'wh_kharkiv', dept: 'Скан/Сборка/Упаковка', name: 'Мороз Артём Витальевич', payType: 'hourly', rate: 125, tenure: 0.9 },
    { wh: 'wh_kharkiv', dept: 'Скан/Сборка/Упаковка', name: 'Лысенко Татьяна Юрьевна', payType: 'hourly', rate: 135, tenure: 4.0 },
    { wh: 'wh_kharkiv', dept: 'Консолидация', name: 'Марченко Игорь Степанович', payType: 'hourly', rate: 140, tenure: 3.8 },
    { wh: 'wh_kyiv_left', dept: 'Администрация', name: 'Петренко Олег Владимирович', payType: 'salary', rate: 38000, tenure: 5.0 },
    { wh: 'wh_kyiv_left', dept: 'Приёмка/размещение', name: 'Бойко Тарас Григорьевич', payType: 'hourly', rate: 150, tenure: 3.4 },
    { wh: 'wh_kyiv_left', dept: 'Скан/Сборка/Упаковка', name: 'Федоренко Алина Викторовна', payType: 'hourly', rate: 145, tenure: 2.4 },
    { wh: 'wh_kyiv_right', dept: 'Администрация', name: 'Самойленко Владимир Александрович', payType: 'salary', rate: 36000, tenure: 3.7 },
    { wh: 'wh_kyiv_right', dept: 'Консолидация', name: 'Войтенко Галина Ивановна', payType: 'hourly', rate: 150, tenure: 3.2 }
  ];

  return specs.map((s, idx) => ({
    id: 'emp_' + (idx + 1),
    warehouseId: s.wh,
    department: s.dept,
    name: s.name,
    position: s.dept === 'Администрация' ? 'Менеджер склада' : 'Специалист склада',
    phone: `+380 (67) ${String(100 + idx).padStart(3, '0')}-12-34`,
    sortOrder: idx + 1,
    housingAllowance: idx % 4 === 1 ? 3000 : 0,
    payType: s.payType,
    rate: s.rate,
    tenureYears: s.tenure,
    sickLeaveMode: 'auto',
    sickLeavePercent: null,
    overtimeMultiplier: 1.5,
    lastTransfer: null
  }));
}

function createDefaultState() {
  const year = new Date().getFullYear();
  const month = new Date().getMonth();
  const periodKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const initial = {
    settings: { normHours: 210, lunchThreshold: 7, webhookUrl: '', autoSync: false },
    warehouses: JSON.parse(JSON.stringify(DEFAULT_WAREHOUSES)),
    employees: buildInitialEmployees(),
    users: [
      { email: 'admin@wms.ua', role: 'admin', warehouseAccess: 'all', departmentAccess: 'all', employeeId: 'emp_1' },
      { email: 'manager@wms.ua', role: 'manager', warehouseAccess: 'wh_kharkiv', departmentAccess: 'Скан/Сборка/Упаковка', employeeId: 'emp_4' },
      { email: 'lead@wms.ua', role: 'shift_lead', warehouseAccess: 'wh_kharkiv', departmentAccess: 'Скан/Сборка/Упаковка', employeeId: 'emp_6' },
      { email: 'user@wms.ua', role: 'user', warehouseAccess: 'wh_kharkiv', departmentAccess: 'Скан/Сборка/Упаковка', employeeId: 'emp_5' }
    ],
    records: { [periodKey]: {} },
    closedMonths: {}
  };

  initial.employees.forEach((emp, idx) => {
    const days = {};
    for (let d = 1; d <= daysInMonth; d++) {
      const dow = new Date(year, month, d).getDay();
      if (dow !== 0 && dow !== 6) {
        days[d] = { type: 'W', rawHours: 10 };
      } else {
        days[d] = { type: 'V', rawHours: 0 };
      }
    }
    initial.records[periodKey][emp.id] = {
      days,
      housing: emp.housingAllowance || 0,
      bonus: idx % 4 === 0 ? 1500 : 0,
      penalty: 0,
      periodRates: []
    };
  });

  return initial;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.warehouses && parsed?.employees) {
        parsed.users = (parsed.users || []).map(normalizeUser);
        if (!parsed.closedMonths) parsed.closedMonths = {};
        return parsed;
      }
    }
  } catch (e) {
    console.error('State load failed:', e);
  }
  const def = createDefaultState();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(def));
  return def;
}

let state = loadState();
let currentUser = (() => {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? normalizeUser(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
})();

let activeWarehouseId = 'all';
let currentYear = new Date().getFullYear();
let currentMonth = new Date().getMonth();
let editingCellContext = null;
let pendingImportRows = [];
let lastImportFile = null;
let lastRemoteHighlight = null;

// =========================================================================
// FIRESTORE USER ROLE RESOLVER
// =========================================================================
async function resolveUserFromFirestore(firebaseUser, fallbackEmail = '') {
  const email = (firebaseUser?.email || fallbackEmail || '').trim().toLowerCase();
  const db = getFirestore();

  // 1. Основной способ: читаем документ users/{uid}
  if (firebaseUser?.uid) {
    try {
      const byUidSnap = await getDoc(doc(db, 'users', firebaseUser.uid));
      if (byUidSnap.exists()) {
        return normalizeUser({
          uid: firebaseUser.uid,
          email,
          ...byUidSnap.data()
        });
      }
    } catch (err) {
      console.warn('Не удалось прочитать users/{uid} из Firestore:', err);
    }
  }

  // 2. Запасной способ: ищем документ в коллекции users по полю email
  if (email) {
    try {
      const q = query(collection(db, 'users'), where('email', '==', email));
      const snap = await getDocs(q);
      if (!snap.empty) {
        const docSnap = snap.docs[0];
        return normalizeUser({
          uid: firebaseUser?.uid || docSnap.id,
          email,
          ...docSnap.data()
        });
      }
    } catch (err) {
      console.warn('Не удалось выполнить поиск пользователя по email в Firestore:', err);
    }
  }

  // 3. Безопасная роль по умолчанию, если документ в Firestore ещё не создан
  return normalizeUser({
    uid: firebaseUser?.uid || '',
    email,
    role: 'user',
    warehouseAccess: 'wh_kharkiv',
    departmentAccess: 'Скан/Сборка/Упаковка',
    employeeId: ''
  });
}

function syncUserCache(resolvedUser) {
  const existingIdx = state.users.findIndex(u => u.email === resolvedUser.email);
  if (existingIdx >= 0) {
    state.users[existingIdx] = resolvedUser;
  } else {
    state.users.push(resolvedUser);
  }
  persistLocalState();
}

// =========================================================================
// REALTIME SYNC ENGINE
// =========================================================================
const syncEngine = new RealtimeSyncEngine((msg) => {
  if (msg.type === 'FULL_STATE_REFRESH') {
    state = loadState();
    if (currentUser) renderTimesheet();
    return;
  }

  if (msg.type === 'META_UPDATED' && msg.payload) {
    if (msg.payload.warehouses) state.warehouses = msg.payload.warehouses;
    if (msg.payload.employees) state.employees = msg.payload.employees;
    if (msg.payload.users) state.users = msg.payload.users.map(normalizeUser);
    if (msg.payload.closedMonths) state.closedMonths = msg.payload.closedMonths;
    if (msg.payload.settings) state.settings = { ...state.settings, ...msg.payload.settings };
    persistLocalState();
    if (currentUser) {
      renderWarehouseTabs();
      updateDepartmentFilterOptions();
      renderTimesheet();
      showToast('Справочники и настройки обновлены другим пользователем', 'info');
    }
    return;
  }

  if (msg.type === 'CELL_PATCH') {
    const { periodKey, empId, day, cellData } = msg;
    if (!state.records[periodKey]) state.records[periodKey] = {};
    if (!state.records[periodKey][empId]) {
      state.records[periodKey][empId] = { days: {}, housing: 0, bonus: 0, penalty: 0, periodRates: [] };
    }
    state.records[periodKey][empId].days[day] = cellData;
    persistLocalState();
    if (currentUser && periodKey === getPeriodKey()) {
      lastRemoteHighlight = { empId, day };
      renderTimesheet();
      updateSyncBadge(`Обновлено онлайн (${new Date().toLocaleTimeString('ru-RU')})`);
    }
    return;
  }

  if (msg.type === 'RECORD_UPDATED' && msg.payload) {
    const { periodKey, empId, payload } = msg;
    if (!state.records[periodKey]) state.records[periodKey] = {};
    state.records[periodKey][empId] = payload;
    persistLocalState();
    if (currentUser && periodKey === getPeriodKey()) {
      renderTimesheet();
      updateSyncBadge(`Cloud Sync ✓ (${new Date().toLocaleTimeString('ru-RU')})`);
    }
  }
});

function persistLocalState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.error('Local save failed:', e);
  }
}

function saveMetaAndBroadcast() {
  persistLocalState();
  syncEngine.pushMetaState({
    warehouses: state.warehouses,
    employees: state.employees,
    users: state.users,
    closedMonths: state.closedMonths,
    settings: state.settings
  });
}

function updateSyncBadge(text) {
  const el = document.getElementById('sync-status-badge');
  if (el) el.textContent = text;
}

// =========================================================================
// HELPERS & UI NOTIFICATIONS
// =========================================================================
function getPeriodKey() {
  return `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
}

function getEmployeeRecord(empId) {
  const pKey = getPeriodKey();
  if (!state.records[pKey]) state.records[pKey] = {};
  if (!state.records[pKey][empId]) {
    const empObj = state.employees.find(e => e.id === empId);
    state.records[pKey][empId] = {
      days: {},
      housing: Number(empObj?.housingAllowance) || 0,
      bonus: 0,
      penalty: 0,
      periodRates: []
    };
  }
  return state.records[pKey][empId];
}

function formatMoney(num) {
  return Number(num || 0).toLocaleString('ru-RU') + ' ₴';
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  const colors = {
    success: 'bg-emerald-600 text-white',
    error: 'bg-rose-600 text-white',
    warning: 'bg-amber-500 text-slate-950',
    info: 'bg-slate-900 dark:bg-slate-800 text-white border border-slate-700'
  };
  el.className = `pointer-events-auto px-4 py-3 rounded-xl shadow-lg text-xs font-medium flex items-center justify-between gap-3 ${colors[type] || colors.info}`;
  el.innerHTML = `<span>${escapeHTML(message)}</span><button type="button" class="opacity-75 hover:opacity-100">✕</button>`;
  el.querySelector('button').addEventListener('click', () => el.remove());
  container.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
}

// =========================================================================
// AUTHENTICATION & NAVIGATION
// =========================================================================
function enterApp() {
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('app-screen').classList.remove('hidden');
  document.getElementById('app-screen').classList.add('flex');

  document.getElementById('current-user-email').textContent = currentUser.email;
  const roleBadge = document.getElementById('current-user-role-badge');
  roleBadge.textContent = ROLE_LABELS[currentUser.role] || 'Пользователь';
  roleBadge.className = `text-[10px] px-2 py-0.5 rounded-full font-semibold ${ROLE_BADGE_CLASSES[currentUser.role] || ROLE_BADGE_CLASSES.user}`;

  const canSettings = canAccessSettings(currentUser);
  document.getElementById('settings-lock-icon').classList.toggle('hidden', canSettings);

  const isUserOnly = currentUser.role === 'user';
  const isAdmin = currentUser.role === 'admin';
  const canEditSchedule = ['admin', 'manager', 'shift_lead'].includes(currentUser.role);

  document.getElementById('btn-autofill').classList.toggle('hidden', !canEditSchedule);
  document.getElementById('btn-period-rates').classList.toggle('hidden', !canSettings);
  document.getElementById('btn-open-import').classList.toggle('hidden', !isAdmin);
  document.getElementById('btn-sync-google').classList.toggle('hidden', isUserOnly);

  activeWarehouseId = (currentUser.warehouseAccess && currentUser.warehouseAccess !== 'all')
    ? currentUser.warehouseAccess
    : 'all';

  document.getElementById('select-month').value = currentMonth;
  document.getElementById('select-year').value = currentYear;

  syncEngine.subscribeToWorkspace(getPeriodKey());
  renderWarehouseTabs();
  updateDepartmentFilterOptions();
  renderTimesheet();
}

function switchMainTab(tab) {
  if (tab === 'settings' && !canAccessSettings(currentUser)) {
    showToast('Доступ запрещён: настройки доступны только Администратору и Руководителю.', 'error');
    return;
  }

  const tsTab = document.getElementById('tab-timesheet');
  const setTab = document.getElementById('tab-settings');
  const navTs = document.getElementById('nav-timesheet');
  const navSet = document.getElementById('nav-settings');

  if (tab === 'timesheet') {
    tsTab.classList.remove('hidden');
    setTab.classList.add('hidden');
    navTs.className = 'px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition bg-white dark:bg-slate-700 shadow-xs text-slate-900 dark:text-white';
    navSet.className = 'px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition text-slate-600 dark:text-slate-300 flex items-center gap-1.5';
    renderWarehouseTabs();
    updateDepartmentFilterOptions();
    renderTimesheet();
  } else {
    tsTab.classList.add('hidden');
    setTab.classList.remove('hidden');
    navSet.className = 'px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition bg-white dark:bg-slate-700 shadow-xs text-slate-900 dark:text-white flex items-center gap-1.5';
    navTs.className = 'px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition text-slate-600 dark:text-slate-300';
    renderSettingsPanel();
  }
}

// =========================================================================
// TIMESHEET RENDERING
// =========================================================================
function getFilteredEmployees() {
  const deptFilter = document.getElementById('filter-department').value;
  const search = document.getElementById('filter-search').value.trim().toLowerCase();
  const allowedWh = currentUser?.warehouseAccess || 'all';
  const allowedDept = currentUser?.departmentAccess || 'all';

  return state.employees
    .filter(emp => {
      if (allowedWh !== 'all' && emp.warehouseId !== allowedWh) return false;
      if (allowedDept !== 'all' && emp.department !== allowedDept) return false;
      if (activeWarehouseId !== 'all' && emp.warehouseId !== activeWarehouseId) return false;
      if (deptFilter !== 'all' && emp.department !== deptFilter) return false;
      if (search) {
        const hay = `${emp.name} ${emp.position || ''} ${emp.phone || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => (Number(a.sortOrder) || 9999) - (Number(b.sortOrder) || 9999));
}

function renderWarehouseTabs() {
  const container = document.getElementById('warehouse-tabs');
  const allowedWh = currentUser?.warehouseAccess || 'all';
  let html = '';

  if (allowedWh === 'all') {
    const activeCls = activeWarehouseId === 'all'
      ? 'bg-brand-600 text-white shadow-xs'
      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700';
    html += `<button type="button" data-wh="all" class="px-3.5 py-2 rounded-xl text-xs font-semibold transition ${activeCls}">
      Все склады <span class="opacity-75 ml-1">(${state.employees.length})</span>
    </button>`;
  }

  state.warehouses.forEach(wh => {
    if (allowedWh !== 'all' && allowedWh !== wh.id) return;
    const count = state.employees.filter(e => e.warehouseId === wh.id).length;
    const activeCls = activeWarehouseId === wh.id
      ? 'bg-brand-600 text-white shadow-xs'
      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700';
    html += `<button type="button" data-wh="${escapeHTML(wh.id)}" class="px-3.5 py-2 rounded-xl text-xs font-semibold transition ${activeCls}">
      ${escapeHTML(wh.name)} <span class="opacity-75 ml-1">(${count})</span>
    </button>`;
  });

  container.innerHTML = html;
}

function updateDepartmentFilterOptions() {
  const select = document.getElementById('filter-department');
  const prevVal = select.value;
  const allowedDept = currentUser?.departmentAccess || 'all';

  if (allowedDept !== 'all') {
    select.innerHTML = `<option value="${escapeHTML(allowedDept)}">${escapeHTML(allowedDept)}</option>`;
    select.value = allowedDept;
    select.disabled = true;
    return;
  }

  select.disabled = false;
  const depts = new Set();
  state.warehouses.forEach(wh => {
    if (activeWarehouseId === 'all' || activeWarehouseId === wh.id) {
      wh.departments.forEach(d => depts.add(d));
    }
  });

  select.innerHTML = '<option value="all">Все подразделения</option>' +
    [...depts].map(d => `<option value="${escapeHTML(d)}">${escapeHTML(d)}</option>`).join('');
  if ([...depts].includes(prevVal)) select.value = prevVal;
}

function renderMonthClosureControls(employees) {
  const container = document.getElementById('month-status-controls');
  const pKey = getPeriodKey();
  const anyClosed = employees.some(e => isDepartmentMonthClosed(state, pKey, e.warehouseId, e.department));
  const allClosed = employees.length > 0 && employees.every(e => isDepartmentMonthClosed(state, pKey, e.warehouseId, e.department));

  let html = '';
  if (allClosed) {
    html += `<span class="px-2.5 py-1.5 rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 text-xs font-semibold">🔒 Месяц закрыт</span>`;
  } else if (anyClosed) {
    html += `<span class="px-2.5 py-1.5 rounded-xl bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-xs font-semibold">🔒 Частично закрыт</span>`;
  }

  if (canUserCloseMonth(currentUser)) {
    html += allClosed
      ? `<button type="button" data-action="toggle-close-month" data-close="0" class="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition">🔓 Открыть месяц</button>`
      : `<button type="button" data-action="toggle-close-month" data-close="1" class="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-semibold transition">🔒 Закрыть месяц</button>`;
  }

  container.innerHTML = html;
}

function renderTimesheet() {
  const employees = getFilteredEmployees();
  const pKey = getPeriodKey();
  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const dayNames = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const whMap = Object.fromEntries(state.warehouses.map(w => [w.id, w.name]));

  renderMonthClosureControls(employees);

  let sumPlan = 0, sumFact = 0, sumOvertimeHours = 0, sumOvertimePay = 0;
  let sumSickDays = 0, sumVacationDays = 0, sumTotalPay = 0;
  const dailyHeadcount = new Array(daysInMonth + 1).fill(0);
  let totalMonthShifts = 0;

  let thead = `<thead>
    <tr class="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
      <th class="sticky-corner-1 bg-slate-100 dark:bg-slate-800 py-2.5 px-3 text-left font-bold min-w-[196px] max-w-[196px] border-r border-slate-200 dark:border-slate-700">Сотрудник</th>
      <th class="sticky-corner-2 bg-slate-100 dark:bg-slate-800 py-2.5 px-2.5 text-left font-semibold min-w-[140px] max-w-[140px] border-r border-slate-200 dark:border-slate-700">Подразделение</th>`;

  for (let d = 1; d <= daysInMonth; d++) {
    const dow = new Date(currentYear, currentMonth, d).getDay();
    const isWknd = (dow === 0 || dow === 6);
    const wkCls = isWknd ? 'bg-rose-50/80 dark:bg-rose-950/30 text-rose-600 dark:text-rose-400' : '';
    thead += `<th class="py-1.5 px-1 text-center font-semibold min-w-[34px] border-r border-slate-200/70 dark:border-slate-700/70 ${wkCls}">
      <div class="text-[11px] leading-none">${d}</div>
      <div class="text-[9px] font-normal opacity-75 mt-0.5">${dayNames[dow]}</div>
    </th>`;
  }

  thead += `
      <th class="py-2 px-2 text-center font-bold bg-indigo-50/80 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-l border-slate-200 dark:border-slate-700">Смен</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800">План ч.</th>
      <th class="py-2 px-2.5 text-right font-bold bg-slate-100 dark:bg-slate-800 text-brand-700 dark:text-brand-300">Факт ч.</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800 text-amber-600 dark:text-amber-400">Перераб. ч.</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800">Оплата база</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800 text-amber-600 dark:text-amber-400">Перераб. ₴</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800">Больничн.</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800">Отпуск</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800 text-sky-600 dark:text-sky-400">Жильё ₴</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800">Премия/Доп</th>
      <th class="py-2 px-2.5 text-right font-semibold bg-slate-100 dark:bg-slate-800 text-rose-600 dark:text-rose-400">Штраф</th>
      <th class="py-2 px-3 text-right font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">ИТОГО ЗП</th>
    </tr>
  </thead>`;

  let tbody = '<tbody class="divide-y divide-slate-200 dark:divide-slate-800">';

  if (employees.length === 0) {
    tbody += `<tr><td colspan="${daysInMonth + 14}" class="py-10 text-center text-slate-400">Сотрудники не найдены по выбранным фильтрам</td></tr>`;
  } else {
    employees.forEach(emp => {
      const rec = getEmployeeRecord(emp.id);
      const calc = calculateEmployeePayroll(emp, rec, state.settings, currentYear, currentMonth);
      const canSeeSalary = canUserSeePayroll(currentUser, emp);
      const canEditCells = canUserEditScheduleForEmployee(state, currentUser, pKey, emp);
      const canEditMoney = canUserEditMoneyAdjustments(state, currentUser, pKey, emp);

      sumPlan += calc.planHours;
      sumFact += calc.factHours;
      sumOvertimeHours += calc.overtimeHours;
      sumSickDays += calc.sickDays;
      sumVacationDays += calc.vacationDays;

      if (canSeeSalary) {
        sumOvertimePay += calc.overtimePay;
        sumTotalPay += calc.totalPay;
      }

      let empShiftsCount = 0;
      const rateLabel = !canSeeSalary
        ? 'Ставка скрыта'
        : (calc.hasCustomPeriodRate
          ? `Часть мес. (${calc.hourlyRate}₴/ч)`
          : (emp.payType === 'salary'
            ? `Оклад ${Number(emp.rate).toLocaleString('ru-RU')}₴`
            : `${emp.rate}₴/ч`));

      const sickBadge = !canSeeSalary
        ? ''
        : (calc.sickIsManual ? `БЛ: ${calc.sickPercent}%` : `Стаж ${emp.tenureYears}г (${calc.sickPercent}%)`);

      const posPhoneLine = [emp.position, emp.phone].filter(Boolean).join(' • ');
      const safeName = escapeHTML(emp.name);
      const safeDept = escapeHTML(emp.department);
      const safeWh = escapeHTML(whMap[emp.warehouseId] || '');
      const safePosPhone = escapeHTML(posPhoneLine);

      tbody += `<tr class="hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors">
        <td class="sticky-col-1 bg-white dark:bg-slate-900 py-1.5 px-2.5 border-r border-slate-200 dark:border-slate-800 min-w-[196px] max-w-[196px]">
          <div class="font-semibold text-slate-900 dark:text-slate-100 truncate" title="${safeName}">${safeName}</div>
          ${safePosPhone ? `<div class="text-[10px] text-indigo-600/90 dark:text-indigo-400 truncate">${safePosPhone}</div>` : ''}
          <div class="text-[10px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-1">
            <span>${escapeHTML(rateLabel)}</span>
            <span>${escapeHTML(sickBadge)}</span>
          </div>
        </td>
        <td class="sticky-col-2 bg-white dark:bg-slate-900 py-1.5 px-2.5 border-r border-slate-200 dark:border-slate-800 min-w-[140px] max-w-[140px]">
          <div class="truncate font-medium text-slate-700 dark:text-slate-300">${safeDept}</div>
          <div class="text-[10px] text-slate-400 truncate">${safeWh}</div>
        </td>`;

      const defaultHourly = emp.payType === 'hourly' ? Number(emp.rate) : (Number(emp.rate) / (Number(state.settings.normHours) || 210));
      const lunchThreshold = Number(state.settings.lunchThreshold) || 7;

      for (let d = 1; d <= daysInMonth; d++) {
        const dow = new Date(currentYear, currentMonth, d).getDay();
        const isWknd = (dow === 0 || dow === 6);
        const cell = rec.days?.[d] || { type: 'V', rawHours: 0 };
        const dayRateInfo = getEffectiveHourlyRateForDay(rec, d, defaultHourly);

        let label = 'В';
        let cellStyle = isWknd
          ? 'bg-rose-50/50 dark:bg-rose-950/20 text-slate-400 dark:text-slate-500'
          : 'text-slate-400 dark:text-slate-600';

        if (cell.type === 'W') {
          const net = calculateNetHours(cell.rawHours, lunchThreshold);
          label = net;
          cellStyle = 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold';
          if (net > 0) {
            dailyHeadcount[d]++;
            empShiftsCount++;
            totalMonthShifts++;
          }
        } else if (cell.type === 'D') {
          const net = calculateNetHours(cell.rawHours, lunchThreshold);
          label = `Д${net}`;
          cellStyle = 'bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 font-bold';
          if (net > 0) {
            dailyHeadcount[d]++;
            empShiftsCount++;
            totalMonthShifts++;
          }
        } else if (cell.type === 'B') {
          label = 'Б';
          cellStyle = 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold';
        } else if (cell.type === 'O') {
          label = 'О';
          cellStyle = 'bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 font-bold';
        }

        if (dayRateInfo.isCustom && canSeeSalary && (cell.type === 'W' || cell.type === 'D')) {
          cellStyle += ' ring-1 ring-indigo-500/70';
        }
        if (lastRemoteHighlight && lastRemoteHighlight.empId === emp.id && lastRemoteHighlight.day === d) {
          cellStyle += ' cell-remote-updated';
        }

        const interactiveCls = canEditCells
          ? 'cursor-pointer hover:ring-2 hover:ring-brand-500'
          : 'cursor-default opacity-95';

        tbody += `<td class="p-0.5 text-center border-r border-slate-100 dark:border-slate-800/80">
          <button type="button" data-cell-emp="${escapeHTML(emp.id)}" data-cell-day="${d}" ${canEditCells ? '' : 'disabled'}
            class="cell-btn w-7 h-7 rounded-md text-[11px] flex items-center justify-center mx-auto ${interactiveCls} ${cellStyle}">
            ${escapeHTML(label)}
          </button>
        </td>`;
      }

      const hiddenBadge = `<span class="text-slate-300 dark:text-slate-600 select-none">•••</span>`;

      tbody += `
        <td class="py-2 px-2 text-center font-bold bg-indigo-50/40 dark:bg-indigo-950/20 text-indigo-700 dark:text-indigo-300 border-l border-slate-200 dark:border-slate-800">${empShiftsCount}</td>
        <td class="py-2 px-2.5 text-right text-slate-500">${calc.planHours}</td>
        <td class="py-2 px-2.5 text-right font-bold text-brand-600 dark:text-brand-400">${calc.factHours}</td>
        <td class="py-2 px-2.5 text-right font-semibold ${calc.overtimeHours > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}">${calc.overtimeHours}</td>
        <td class="py-2 px-2.5 text-right font-medium">${canSeeSalary ? formatMoney(calc.basePay) : hiddenBadge}</td>
        <td class="py-2 px-2.5 text-right font-medium ${calc.overtimePay > 0 && canSeeSalary ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}">${canSeeSalary ? formatMoney(calc.overtimePay) : hiddenBadge}</td>
        <td class="py-2 px-2.5 text-right">${calc.sickDays > 0 ? (canSeeSalary ? `${calc.sickDays}д (${formatMoney(calc.sickPay)})` : `${calc.sickDays}д`) : '<span class="text-slate-400">0</span>'}</td>
        <td class="py-2 px-2.5 text-right">${calc.vacationDays > 0 ? (canSeeSalary ? `${calc.vacationDays}д (${formatMoney(calc.vacationPay)})` : `${calc.vacationDays}д`) : '<span class="text-slate-400">0</span>'}</td>
        <td class="py-1.5 px-2 text-right">${canSeeSalary ? (canEditMoney ? `<input type="number" min="0" step="50" value="${Number(rec.housing) || 0}" data-adj-emp="${escapeHTML(emp.id)}" data-adj-field="housing" class="w-20 px-1.5 py-1 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-sky-600" />` : formatMoney(rec.housing || 0)) : hiddenBadge}</td>
        <td class="py-1.5 px-2 text-right">${canSeeSalary ? (canEditMoney ? `<input type="number" min="0" step="50" value="${Number(rec.bonus) || 0}" data-adj-emp="${escapeHTML(emp.id)}" data-adj-field="bonus" class="w-20 px-1.5 py-1 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-emerald-600" />` : formatMoney(rec.bonus || 0)) : hiddenBadge}</td>
        <td class="py-1.5 px-2 text-right">${canSeeSalary ? (canEditMoney ? `<input type="number" min="0" step="50" value="${Number(rec.penalty) || 0}" data-adj-emp="${escapeHTML(emp.id)}" data-adj-field="penalty" class="w-20 px-1.5 py-1 text-right rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-rose-600" />` : formatMoney(rec.penalty || 0)) : hiddenBadge}</td>
        <td class="py-2 px-3 text-right font-bold text-sm bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-300">${canSeeSalary ? formatMoney(calc.totalPay) : hiddenBadge}</td>
      </tr>`;
    });
  }

  tbody += '</tbody>';
  lastRemoteHighlight = null;

  let tfoot = `<tfoot>
    <tr class="bg-indigo-50/90 dark:bg-indigo-950/50 border-t-2 border-indigo-200 dark:border-indigo-800 font-bold text-indigo-900 dark:text-indigo-200">
      <td class="sticky-col-1 bg-indigo-50 dark:bg-slate-900 py-2 px-3 border-r border-indigo-200 dark:border-indigo-800">👥 На смене (чел.)</td>
      <td class="sticky-col-2 bg-indigo-50 dark:bg-slate-900 py-2 px-2.5 border-r border-indigo-200 dark:border-indigo-800 text-[11px] font-medium">Всего: ${totalMonthShifts} смен</td>`;

  for (let d = 1; d <= daysInMonth; d++) {
    tfoot += `<td class="py-2 px-1 text-center border-r border-indigo-200/60 dark:border-indigo-800/60 text-[11px]">${dailyHeadcount[d]}</td>`;
  }

  tfoot += `
      <td class="py-2 px-2 text-center bg-indigo-100 dark:bg-indigo-900/60">${totalMonthShifts}</td>
      <td class="py-2 px-2.5 text-right">${sumPlan}</td>
      <td class="py-2 px-2.5 text-right">${Math.round(sumFact * 10) / 10}</td>
      <td class="py-2 px-2.5 text-right">${Math.round(sumOvertimeHours * 10) / 10}</td>
      <td colspan="7" class="py-2 px-2.5 text-right text-[11px] font-medium text-slate-500">Итого к выплате</td>
      <td class="py-2 px-3 text-right font-bold text-sm text-emerald-700 dark:text-emerald-300">${formatMoney(sumTotalPay)}</td>
    </tr>
  </tfoot>`;

  document.getElementById('timesheet-table').innerHTML = thead + tbody + tfoot;
  document.getElementById('table-footer-count').textContent = `Отображено сотрудников: ${employees.length} • Всего смен: ${totalMonthShifts}`;
  document.getElementById('table-footer-hint').textContent = currentUser?.role === 'user'
    ? '🔒 Режим просмотра: вы видите график подразделения и расчёт только собственной зарплаты.'
    : '💡 Нажмите на ячейку дня для редактирования смены. Изменения синхронизируются с остальными пользователями онлайн.';

  renderWeeklySummaryPanel(dailyHeadcount, daysInMonth, totalMonthShifts);
  renderKpiCards({
    count: employees.length,
    totalMonthShifts,
    sumPlan,
    sumFact: Math.round(sumFact * 10) / 10,
    sumOvertimeHours: Math.round(sumOvertimeHours * 10) / 10,
    sumOvertimePay,
    sumSickDays,
    sumVacationDays,
    sumTotalPay,
    isUserOnly: currentUser?.role === 'user'
  });
}

function renderWeeklySummaryPanel(dailyHeadcount, daysInMonth, totalMonthShifts) {
  const panel = document.getElementById('weekly-summary-panel');
  const weeks = [];
  let cur = { startDay: 1, endDay: 1, shifts: 0, maxPeople: 0, daysCount: 0 };

  for (let d = 1; d <= daysInMonth; d++) {
    const dow = new Date(currentYear, currentMonth, d).getDay();
    if (d > 1 && dow === 1) {
      weeks.push(cur);
      cur = { startDay: d, endDay: d, shifts: 0, maxPeople: 0, daysCount: 0 };
    }
    cur.endDay = d;
    const people = dailyHeadcount[d] || 0;
    cur.shifts += people;
    cur.daysCount++;
    if (people > cur.maxPeople) cur.maxPeople = people;
  }
  weeks.push(cur);

  panel.innerHTML = `
    <div class="text-xs font-bold text-slate-800 dark:text-slate-100 mb-2">📊 Сводка выходов по неделям (всего ${totalMonthShifts} смен)</div>
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
      ${weeks.map((w, idx) => `
        <div class="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/70">
          <div class="flex justify-between text-[11px] text-slate-500">
            <span class="font-semibold text-slate-700 dark:text-slate-200">Неделя ${idx + 1}</span>
            <span>${w.startDay}–${w.endDay}</span>
          </div>
          <div class="mt-1 flex justify-between items-baseline">
            <span class="text-sm font-bold text-indigo-600 dark:text-indigo-400">${w.shifts} смен</span>
            <span class="text-[10px] text-slate-500">макс. ${w.maxPeople} чел.</span>
          </div>
        </div>
      `).join('')}
    </div>`;
}

function renderKpiCards(stats) {
  const cards = [
    { label: 'Сотрудников / Смен', value: `${stats.count} сотр.`, sub: `Смен: ${stats.totalMonthShifts}`, accent: 'text-slate-900 dark:text-white' },
    { label: 'Факт (чистыми)', value: `${stats.sumFact} ч`, sub: `План: ${stats.sumPlan} ч`, accent: 'text-brand-600 dark:text-brand-400' },
    { label: 'Переработка', value: `${stats.sumOvertimeHours} ч`, sub: stats.isUserOnly ? 'Своя' : formatMoney(stats.sumOvertimePay), accent: 'text-amber-600 dark:text-amber-400' },
    { label: 'Больничные', value: `${stats.sumSickDays} дн.`, sub: 'По стажу / %', accent: 'text-amber-700 dark:text-amber-300' },
    { label: 'Отпускные', value: `${stats.sumVacationDays} дн.`, sub: '100% ставки', accent: 'text-purple-600 dark:text-purple-400' },
    { label: stats.isUserOnly ? 'Ваша зарплата' : 'Фонд оплаты (ЗП)', value: formatMoney(stats.sumTotalPay), sub: 'К выплате', accent: 'text-emerald-600 dark:text-emerald-400' }
  ];

  document.getElementById('kpi-cards').innerHTML = cards.map(c => `
    <div class="bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs">
      <div class="text-[11px] font-medium text-slate-500">${c.label}</div>
      <div class="text-base sm:text-lg font-bold mt-1 ${c.accent}">${c.value}</div>
      <div class="text-[10px] text-slate-400 mt-0.5">${c.sub}</div>
    </div>
  `).join('');
}

// =========================================================================
// CELL MODAL & LIVE PATCHING
// =========================================================================
function openCellModal(empId, day) {
  const emp = state.employees.find(e => e.id === empId);
  if (!emp || !canUserEditScheduleForEmployee(state, currentUser, getPeriodKey(), emp)) {
    showToast('Редактирование недоступно (нет прав или месяц закрыт).', 'warning');
    return;
  }

  const rec = getEmployeeRecord(empId);
  const currentCell = rec.days?.[day] || { type: 'V', rawHours: 10, overrideRate: '' };
  editingCellContext = { empId, day };

  document.getElementById('cell-modal-title').textContent = emp.name;
  document.getElementById('cell-modal-subtitle').textContent = `${emp.department} • ${day}.${String(currentMonth + 1).padStart(2, '0')}.${currentYear}`;
  document.getElementById('cell-type').value = currentCell.type;
  document.getElementById('cell-hours').value = currentCell.rawHours || 10;
  document.getElementById('cell-override-rate').value = currentCell.overrideRate || '';

  const modal = document.getElementById('cell-modal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

async function applyCellChange(type, rawHours, overrideRate = null) {
  if (!editingCellContext) return;
  const { empId, day } = editingCellContext;
  const emp = state.employees.find(e => e.id === empId);
  const pKey = getPeriodKey();
  if (!emp || !canUserEditScheduleForEmployee(state, currentUser, pKey, emp)) return;

  const rec = getEmployeeRecord(empId);
  const cellData = {
    type,
    rawHours: (type === 'W' || type === 'D') ? sanitizeNumber(rawHours, 0, 24, 0) : 0,
    overrideRate: (type === 'W' || type === 'D') && overrideRate ? sanitizeNumber(overrideRate, 1, 100000, null) : null
  };

  rec.days[day] = cellData;
  persistLocalState();
  await syncEngine.pushCellPatch(pKey, empId, day, cellData, rec);

  document.getElementById('cell-modal').classList.add('hidden');
  document.getElementById('cell-modal').classList.remove('flex');
  editingCellContext = null;
  renderTimesheet();
}

// =========================================================================
// SETTINGS PANEL
// =========================================================================
function renderSettingsPanel() {
  const isAdmin = currentUser?.role === 'admin';
  document.getElementById('settings-global-section').classList.toggle('hidden', !isAdmin);
  document.getElementById('settings-warehouses-section').classList.toggle('hidden', !isAdmin);
  document.getElementById('btn-reset-demo-data').classList.toggle('hidden', !isAdmin);

  if (isAdmin) {
    document.getElementById('setting-norm-hours').value = state.settings.normHours;
    document.getElementById('setting-lunch-threshold').value = state.settings.lunchThreshold;
    document.getElementById('setting-webhook-url').value = state.settings.webhookUrl || '';
    document.getElementById('setting-auto-sync').checked = Boolean(state.settings.autoSync);

    document.getElementById('settings-warehouses-list').innerHTML = state.warehouses.map(wh => `
      <div class="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/60">
        <div>
          <div class="font-semibold text-xs">${escapeHTML(wh.name)}</div>
          <div class="text-[11px] text-slate-500">Подразделений: ${wh.departments.length}</div>
        </div>
      </div>
    `).join('');
  }

  const whSelect = document.getElementById('emp-wh');
  const permWh = document.getElementById('perm-warehouse');
  const whOpts = state.warehouses.map(w => `<option value="${escapeHTML(w.id)}">${escapeHTML(w.name)}</option>`).join('');
  whSelect.innerHTML = whOpts;
  permWh.innerHTML = `<option value="all">Все склады</option>` + whOpts;

  const firstWh = state.warehouses[0];
  document.getElementById('emp-dept').innerHTML = (firstWh?.departments || []).map(d => `<option value="${escapeHTML(d)}">${escapeHTML(d)}</option>`).join('');

  const visibleEmps = state.employees.filter(e => isEmployeeInManagerScope(currentUser, e));
  document.getElementById('settings-emp-count').textContent = visibleEmps.length;

  document.getElementById('settings-employees-tbody').innerHTML = visibleEmps.map((emp, idx) => `
    <tr>
      <td class="py-2 px-2 text-center font-semibold">${emp.sortOrder || idx + 1}</td>
      <td class="py-2 px-3 font-semibold">${escapeHTML(emp.name)}</td>
      <td class="py-2 px-3">${escapeHTML(emp.position || '')}</td>
      <td class="py-2 px-3">${escapeHTML(emp.phone || '')}</td>
      <td class="py-2 px-3">${escapeHTML(state.warehouses.find(w => w.id === emp.warehouseId)?.name || '')}</td>
      <td class="py-2 px-3">${escapeHTML(emp.department)}</td>
      <td class="py-2 px-3">${emp.payType === 'salary' ? 'Ставка' : 'Почасовка'}</td>
      <td class="py-2 px-3 font-semibold">${emp.rate}</td>
      <td class="py-2 px-3 text-sky-600">${emp.housingAllowance || 0}</td>
      <td class="py-2 px-3">${emp.tenureYears}</td>
      <td class="py-2 px-3">${getSickLeavePercent(emp)}%</td>
      <td class="py-2 px-3">${emp.overtimeMultiplier || 1.5}x</td>
      <td class="py-2 px-3 text-right">
        <button type="button" data-del-emp="${escapeHTML(emp.id)}" class="px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50">Удалить</button>
      </td>
    </tr>
  `).join('');

  document.getElementById('settings-users-tbody').innerHTML = state.users.map(u => `
    <tr>
      <td class="py-2 px-3 font-semibold">${escapeHTML(u.email)}</td>
      <td class="py-2 px-3">${escapeHTML(ROLE_LABELS[u.role] || u.role)}</td>
      <td class="py-2 px-3">${escapeHTML(u.warehouseAccess)}</td>
      <td class="py-2 px-3">${escapeHTML(u.departmentAccess)}</td>
      <td class="py-2 px-3">${escapeHTML(state.employees.find(e => e.id === u.employeeId)?.name || '—')}</td>
      <td class="py-2 px-3 text-right">
        ${u.email !== currentUser?.email ? `<button type="button" data-del-user="${escapeHTML(u.email)}" class="text-rose-600 hover:underline">Отозвать</button>` : '<span class="text-slate-400">Текущий</span>'}
      </td>
    </tr>
  `).join('');
}

// =========================================================================
// EVENT DELEGATION & BOOTSTRAP
// =========================================================================
document.addEventListener('DOMContentLoaded', async () => {
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === 'dark' || (!savedTheme && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
    document.documentElement.classList.add('dark');
  }

  const cloudStatus = await syncEngine.initCloud();
  const modeLabel = document.getElementById('auth-sync-mode-label');
  if (cloudStatus.connected) {
    modeLabel.textContent = 'Режим: Firebase Cloud Sync (Live)';
    document.getElementById('demo-role-box').classList.add('hidden');
  } else {
    modeLabel.textContent = 'Режим: Локальный + Вкладки (BroadcastChannel)';
  }

  // Demo preset selector
  document.getElementById('auth-demo-preset')?.addEventListener('change', (e) => {
    document.getElementById('auth-email').value = e.target.value;
  });

  // Login submit
  document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('auth-email').value.trim().toLowerCase();
    const password = document.getElementById('auth-password').value;

    let firebaseUser = null;
    if (IS_CLOUD_ENABLED) {
      try {
        const cred = await syncEngine.signInCloud(email, password);
        firebaseUser = cred?.user || getAuth().currentUser;
      } catch (err) {
        showToast('Ошибка входа Firebase Auth: ' + err.message, 'error');
        return;
      }
    }

    let userRecord;
    if (IS_CLOUD_ENABLED) {
      userRecord = await resolveUserFromFirestore(firebaseUser, email);
    } else {
      userRecord = state.users.find(u => u.email === email);
      if (!userRecord) {
        userRecord = normalizeUser({
          email,
          role: 'user',
          warehouseAccess: 'wh_kharkiv',
          departmentAccess: 'Скан/Сборка/Упаковка',
          employeeId: ''
        });
      }
    }

    syncUserCache(userRecord);
    currentUser = normalizeUser(userRecord);
    localStorage.setItem(SESSION_KEY, JSON.stringify(currentUser));
    enterApp();
    showToast(`Вход выполнен: ${currentUser.email} (${ROLE_LABELS[currentUser.role] || currentUser.role})`, 'success');
  });

  // Global click delegation
  document.body.addEventListener('click', (e) => {
    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.action;
      if (action === 'toggle-theme') toggleTheme();
      if (action === 'logout') {
        currentUser = null;
        localStorage.removeItem(SESSION_KEY);
        syncEngine.clearCloudSubscriptions();
        document.getElementById('app-screen').classList.add('hidden');
        document.getElementById('auth-screen').classList.remove('hidden');
      }
      if (action === 'open-help') {
        document.getElementById('help-modal').classList.remove('hidden');
        document.getElementById('help-modal').classList.add('flex');
      }
      if (action === 'export-csv') {
        const visibleEmps = getFilteredEmployees().filter(emp => canUserSeePayroll(currentUser, emp));
        const rows = buildExportDataset(state, visibleEmps, getPeriodKey(), currentYear, currentMonth);
        exportPayrollToCSV(rows, getPeriodKey());
        showToast(`Файл ZP_Tabel_${getPeriodKey()}.csv выгружен`, 'success');
      }
      if (action === 'open-import') {
        if (currentUser?.role !== 'admin') return showToast('Только для Администратора', 'error');
        document.getElementById('import-modal').classList.remove('hidden');
        document.getElementById('import-modal').classList.add('flex');
      }
      if (action === 'autofill-month') {
        const employees = getFilteredEmployees();
        const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
        const pKey = getPeriodKey();
        let updated = 0;
        employees.forEach(emp => {
          if (!canUserEditScheduleForEmployee(state, currentUser, pKey, emp)) return;
          const rec = getEmployeeRecord(emp.id);
          for (let d = 1; d <= daysInMonth; d++) {
            const dow = new Date(currentYear, currentMonth, d).getDay();
            if (dow !== 0 && dow !== 6 && (!rec.days[d] || rec.days[d].type === 'V')) {
              rec.days[d] = { type: 'W', rawHours: 10 };
              updated++;
            }
          }
          syncEngine.pushCellPatch(pKey, emp.id, 1, rec.days[1], rec);
        });
        persistLocalState();
        renderTimesheet();
        showToast(`Заполнено ${updated} смен`, 'success');
      }
      if (action === 'toggle-close-month') {
        if (!canUserCloseMonth(currentUser)) return;
        const shouldClose = actionBtn.dataset.close === '1';
        const pKey = getPeriodKey();
        getFilteredEmployees().forEach(emp => {
          const k = `${pKey}::${emp.warehouseId}::${emp.department}`;
          if (shouldClose) state.closedMonths[k] = { closedBy: currentUser.email, closedAt: Date.now() };
          else delete state.closedMonths[k];
        });
        saveMetaAndBroadcast();
        renderTimesheet();
        showToast(shouldClose ? 'Месяц закрыт' : 'Месяц открыт', shouldClose ? 'warning' : 'success');
      }
      if (action === 'save-settings') {
        if (currentUser?.role !== 'admin') return;
        state.settings.normHours = sanitizeNumber(document.getElementById('setting-norm-hours').value, 50, 400, 210);
        state.settings.lunchThreshold = sanitizeNumber(document.getElementById('setting-lunch-threshold').value, 1, 15, 7);
        state.settings.webhookUrl = document.getElementById('setting-webhook-url').value.trim();
        state.settings.autoSync = document.getElementById('setting-auto-sync').checked;
        saveMetaAndBroadcast();
        showToast('Настройки сохранены и синхронизированы', 'success');
      }
      if (action === 'reset-demo') {
        if (currentUser?.role !== 'admin') return;
        localStorage.removeItem(STORAGE_KEY);
        state = loadState();
        saveMetaAndBroadcast();
        renderSettingsPanel();
        showToast('Демо-данные восстановлены', 'success');
      }
    }

    // Tab switching
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) switchMainTab(tabBtn.dataset.tab);

    // Warehouse filter tabs
    const whBtn = e.target.closest('[data-wh]');
    if (whBtn) {
      activeWarehouseId = whBtn.dataset.wh;
      renderWarehouseTabs();
      updateDepartmentFilterOptions();
      renderTimesheet();
    }

    // Cell click
    const cellBtn = e.target.closest('[data-cell-emp]');
    if (cellBtn && !cellBtn.disabled) {
      openCellModal(cellBtn.dataset.cellEmp, Number(cellBtn.dataset.cellDay));
    }

    // Cell modal presets
    const presetBtn = e.target.closest('[data-preset]');
    if (presetBtn) {
      const [type, hrs] = presetBtn.dataset.preset.split(':');
      applyCellChange(type, Number(hrs));
    }

    // Close modal buttons
    const closeModalBtn = e.target.closest('[data-close-modal]');
    if (closeModalBtn) {
      const modal = document.getElementById(closeModalBtn.dataset.closeModal);
      if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
      }
    }
  });

  // Save cell modal manual values
  document.getElementById('btn-save-cell')?.addEventListener('click', () => {
    const type = document.getElementById('cell-type').value;
    const rawHours = Number(document.getElementById('cell-hours').value) || 0;
    const overrideRate = document.getElementById('cell-override-rate').value;
    applyCellChange(type, rawHours, overrideRate);
  });

  // Period & filters listeners
  document.getElementById('select-month')?.addEventListener('change', (e) => {
    currentMonth = Number(e.target.value);
    syncEngine.subscribeToWorkspace(getPeriodKey());
    renderTimesheet();
  });
  document.getElementById('select-year')?.addEventListener('change', (e) => {
    currentYear = Number(e.target.value);
    syncEngine.subscribeToWorkspace(getPeriodKey());
    renderTimesheet();
  });
  document.getElementById('filter-department')?.addEventListener('change', renderTimesheet);
  document.getElementById('filter-search')?.addEventListener('input', renderTimesheet);

  // Money adjustments change
  document.getElementById('timesheet-table')?.addEventListener('change', async (e) => {
    const input = e.target.closest('[data-adj-emp]');
    if (!input) return;
    const empId = input.dataset.adjEmp;
    const field = input.dataset.adjField;
    const emp = state.employees.find(x => x.id === empId);
    const pKey = getPeriodKey();
    if (!emp || !canUserEditMoneyAdjustments(state, currentUser, pKey, emp)) return;

    const rec = getEmployeeRecord(empId);
    rec[field] = sanitizeNumber(input.value, 0, 500000, 0);
    persistLocalState();
    await syncEngine.pushCellPatch(pKey, empId, 1, rec.days[1] || { type: 'V', rawHours: 0 }, rec);
    renderTimesheet();
  });

  // Add employee form
  document.getElementById('add-employee-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!canAccessSettings(currentUser)) return;
    const newEmp = {
      id: 'emp_' + Date.now(),
      name: document.getElementById('emp-name').value.trim(),
      position: document.getElementById('emp-position').value.trim(),
      phone: document.getElementById('emp-phone').value.trim(),
      warehouseId: document.getElementById('emp-wh').value,
      department: document.getElementById('emp-dept').value,
      payType: document.getElementById('emp-pay-type').value,
      rate: sanitizeNumber(document.getElementById('emp-rate').value, 1, 500000, 100),
      housingAllowance: sanitizeNumber(document.getElementById('emp-housing').value, 0, 100000, 0),
      tenureYears: sanitizeNumber(document.getElementById('emp-tenure').value, 0, 50, 1),
      sickLeaveMode: document.getElementById('emp-sick-pct').value !== '' ? 'manual' : 'auto',
      sickLeavePercent: document.getElementById('emp-sick-pct').value !== '' ? sanitizeNumber(document.getElementById('emp-sick-pct').value, 0, 100, 100) : null,
      overtimeMultiplier: 1.5,
      sortOrder: 0
    };
    state.employees.unshift(newEmp);
    saveMetaAndBroadcast();
    e.target.reset();
    renderSettingsPanel();
    showToast(`Сотрудник ${newEmp.name} добавлен`, 'success');
  });

  // Add permission form
  document.getElementById('add-permission-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!canAccessSettings(currentUser)) return;
    const email = document.getElementById('perm-email').value.trim().toLowerCase();
    const role = document.getElementById('perm-role').value;
    const warehouseAccess = document.getElementById('perm-warehouse').value;
    const departmentAccess = document.getElementById('perm-department').value;
    const employeeId = document.getElementById('perm-employee').value;

    const existing = state.users.find(u => u.email === email);
    if (existing) {
      Object.assign(existing, normalizeUser({ email, role, warehouseAccess, departmentAccess, employeeId }));
    } else {
      state.users.push(normalizeUser({ email, role, warehouseAccess, departmentAccess, employeeId }));
    }
    saveMetaAndBroadcast();
    e.target.reset();
    renderSettingsPanel();
    showToast(`Права для ${email} сохранены`, 'success');
  });

  // Восстановление сессии и обновление роли с сервера Firestore
  if (IS_CLOUD_ENABLED) {
    onAuthStateChanged(getAuth(), async (fbUser) => {
      if (fbUser) {
        const freshUser = await resolveUserFromFirestore(fbUser, fbUser.email);
        syncUserCache(freshUser);
        currentUser = freshUser;
        localStorage.setItem(SESSION_KEY, JSON.stringify(currentUser));
        enterApp();
      } else if (currentUser) {
        enterApp();
      }
    });
  } else if (currentUser) {
    enterApp();
  }
});
