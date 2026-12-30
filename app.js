import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const isMobile = () => window.innerWidth < 640;
const getLedgerPageSize = () => (isMobile() ? 10 : 20);

// 금액 입력 파싱·포맷 유틸 (천 단위 콤마, 앞자리 0 자동 정리)
const parseMoney = (val, allowNeg = false) => {
  const s = String(val ?? '').trim();
  const isNeg = allowNeg && s.startsWith('-');
  const digits = s.replace(/[^0-9]/g, '');
  if (!digits) return 0;
  const num = Number(digits);
  return isNeg && num !== 0 ? -num : num;
};
const formatMoney = (val, allowNeg = false) => {
  const s = String(val ?? '').trim();
  if (s === '' || (allowNeg && s === '-')) return s;
  const isNeg = allowNeg && s.startsWith('-');
  const digits = s.replace(/[^0-9]/g, '');
  if (!digits) return isNeg ? '-' : '';
  const num = Number(digits);
  return (isNeg && num !== 0 ? '-' : '') + num.toLocaleString('ko-KR');
};
const setMoneyValue = (id, num) => {
  const el = $(id);
  if (!el) return;
  const allowNeg = el.dataset.allowNeg === 'true';
  const n = Number(num || 0);
  el.value = allowNeg ? n.toLocaleString('ko-KR') : Math.max(0, n).toLocaleString('ko-KR');
};

const bindMoneyInputs = () => {
  document.querySelectorAll('.money-input').forEach(el => {
    const allowNeg = el.dataset.allowNeg === 'true';
    el.addEventListener('focus', () => {
      if (el.value.trim() === '0') el.value = '';
    });
    el.addEventListener('input', () => {
      const raw = el.value;
      const selEnd = el.selectionEnd ?? raw.length;
      const digitsBefore = raw.slice(0, selEnd).replace(/[^0-9-]/g, '').length;
      const formatted = formatMoney(raw, allowNeg);
      el.value = formatted;
      if (document.activeElement === el && typeof el.setSelectionRange === 'function') {
        let pos = 0, seen = 0;
        while (pos < formatted.length && seen < digitsBefore) {
          if (/[0-9-]/.test(formatted[pos])) seen++;
          pos++;
        }
        el.setSelectionRange(pos, pos);
      }
      if (el.id === 'pay-amount') window.app?.updatePaymentPreview?.();
    });
    el.addEventListener('blur', () => {
      const s = el.value.trim();
      el.value = (s === '' || s === '-') ? '0' : (formatMoney(s, allowNeg) || '0');
      if (el.id === 'pay-amount') window.app?.updatePaymentPreview?.();
    });
  });
};

// 모든 날짜(date)·월(month) 입력칸 어디를 눌러도 바로 달력 팝업 열기
document.addEventListener('click', (e) => {
  const el = e.target;
  if (el && el.tagName === 'INPUT' && (el.type === 'date' || el.type === 'month')) {
    try {
      if (typeof el.showPicker === 'function') el.showPicker();
    } catch {}
  }
});

const getLocalToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const getCurrentYM = () => getLocalToday().slice(0, 7);
const shortDate = (s) => (s && s.length >= 10) ? s.slice(2, 10) : (s || '');
const addMonths = (ym, delta) => {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
};
const countMonths = (s, e) => {
  if (!s || !e) return 0;
  const [sy, sm] = s.split('-').map(Number);
  const [ey, em] = e.split('-').map(Number);
  return Math.max(1, (ey - sy) * 12 + (em - sm) + 1);
};
const fmtKRW = (n) => `${Number(n || 0).toLocaleString('ko-KR')}원`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const sortKo = (arr) => [...arr].sort((a, b) => String(a || '').localeCompare(String(b || ''), 'ko'));
const sortMembers = (arr) => [...arr].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'));

const defaultState = () => ({
  settings: {
    startYearMonth: '2026-01',
    initialBalance: 0,
    feeHistory: [{ effectiveMonth: '2026-01', amount: 10000 }],
    categories: {
      income: sortKo(['찬조금', '통장이자', 'N빵정산', '기타수입']),
      expense: sortKo(['식비', '카페', '간식·주류', '경조사', '모임운영비', '기타지출'])
    }
  },
  members: [],
  payments: [],
  transactions: []
});

const normalizeState = (raw) => {
  const def = defaultState();
  if (!raw || typeof raw !== 'object') return def;
  const feeHistory = Array.isArray(raw.settings?.feeHistory) && raw.settings.feeHistory.length
    ? raw.settings.feeHistory.map(f => ({ effectiveMonth: f.effectiveMonth || '2026-01', amount: Number(f.amount || 0) }))
        .sort((a, b) => a.effectiveMonth.localeCompare(b.effectiveMonth))
    : def.settings.feeHistory;
  const members = Array.isArray(raw.members) ? raw.members.map(m => ({
    id: m.id || uid(),
    name: m.name || '',
    isTarget: m.isTarget !== false,
    joinMonth: m.joinMonth || '2026-01',
    leaveMonth: m.leaveMonth || '',
    note: m.note || '',
    pauses: Array.isArray(m.pauses) ? [...m.pauses].sort((a, b) => (a.startMonth || '').localeCompare(b.startMonth || '')) : []
  })) : [];
  return {
    settings: {
      startYearMonth: raw.settings?.startYearMonth || '2026-01',
      initialBalance: Number(raw.settings?.initialBalance || 0),
      feeHistory,
      categories: {
        income: sortKo(Array.isArray(raw.settings?.categories?.income) && raw.settings.categories.income.length ? raw.settings.categories.income : def.settings.categories.income),
        expense: sortKo(Array.isArray(raw.settings?.categories?.expense) && raw.settings.categories.expense.length ? raw.settings.categories.expense : def.settings.categories.expense)
      }
    },
    members: sortMembers(members),
    payments: Array.isArray(raw.payments) ? raw.payments : [],
    transactions: Array.isArray(raw.transactions) ? raw.transactions : []
  };
};

const ui = {
  tab: 'dashboard',
  settingSubTab: 'members',
  dashMonth: getCurrentYM(),
  feeYear: Number(getCurrentYM().slice(0, 4)),
  ledgerYear: Number(getCurrentYM().slice(0, 4)),
  ledgerType: 'all',
  ledgerQuery: '',
  ledgerLimit: getLedgerPageSize(),
  memberFilter: 'target',
  txModalType: 'expense',
  catOpen: { income: false, expense: false },
  draftPauses: [],
  confirmCb: null
};

let state = defaultState();
let autoBackups = [];
let isDataLoaded = false;
let unsubMain = null, fbDb = null, fbAuth = null, mainDocRef = null, backupDocRef = null, toastTimer = null;

const showView = (id) => ['view-loading', 'view-login', 'view-app'].forEach(v => $(v).classList.toggle('hidden', v !== id));
const setSyncBadge = (mode) => {
  const el = $('sync-badge');
  if (!el) return;
  const map = {
    saving: ['bg-amber-500/10 text-amber-300 border-amber-500/20', 'bg-amber-400 animate-pulse', '저장 중'],
    error: ['bg-rose-500/10 text-rose-300 border-rose-500/20', 'bg-rose-400', '동기화 오류'],
    ok: ['bg-emerald-500/10 text-emerald-300 border-emerald-500/20', 'bg-emerald-400', '동기화됨']
  }[mode] || [];
  el.className = `hidden sm:inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full border ${map[0]}`;
  el.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${map[1]}"></span>${map[2]}`;
};

const toast = (msg) => {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
};
const showAlert = (msg, title = '안내') => {
  $('alert-title').textContent = title;
  $('alert-message').textContent = msg;
  $('modal-alert').classList.remove('hidden');
};
const showConfirm = (msg, onOk, title = '확인') => {
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = msg;
  ui.confirmCb = onOk;
  $('modal-confirm').classList.remove('hidden');
};
$('confirm-ok-btn').addEventListener('click', () => {
  const cb = ui.confirmCb;
  ui.confirmCb = null;
  $('modal-confirm').classList.add('hidden');
  if (cb) cb();
});

const getFeeForMonth = (ym) => {
  const hist = [...state.settings.feeHistory].sort((a, b) => a.effectiveMonth.localeCompare(b.effectiveMonth));
  let amt = hist[0]?.amount ?? 10000;
  for (const h of hist) if (h.effectiveMonth <= ym) amt = Number(h.amount || 0);
  return amt;
};
const getPauseForMonth = (m, ym) => (m.pauses || []).find(p => p.startMonth && p.endMonth && ym >= p.startMonth && ym <= p.endMonth) || null;
const isActiveTargetAt = (m, ym) => m.isTarget && !(m.leaveMonth && ym >= m.leaveMonth);
const getMemberMonthStatus = (m, ym) => {
  const payment = state.payments.find(p => p.memberId === m.id && p.month === ym);
  if (payment) return { status: 'paid', payment };
  if (ym < (m.joinMonth || state.settings.startYearMonth)) return { status: 'before-join' };
  if (m.leaveMonth && ym >= m.leaveMonth) return { status: 'left' };
  if (!m.isTarget) return { status: 'non-target' };
  const pause = getPauseForMonth(m, ym);
  if (pause) return { status: 'paused', pause };
  return { status: 'unpaid' };
};
const getMemberName = (id) => state.members.find(x => x.id === id)?.name || '(삭제된 회원)';
const getTotalBalance = () => {
  const fee = state.payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const inc = state.transactions.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount || 0), 0);
  const exp = state.transactions.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount || 0), 0);
  return Number(state.settings.initialBalance || 0) + fee + inc - exp;
};
const getYearSums = (y) => {
  const feeSum = state.payments.filter(p => (p.payDate || '').startsWith(y) || (!p.payDate && (p.month || '').startsWith(y))).reduce((s, p) => s + Number(p.amount || 0), 0);
  const incOther = state.transactions.filter(t => t.type === 'income' && (t.date || '').startsWith(y)).reduce((s, t) => s + Number(t.amount || 0), 0);
  const totalExpense = state.transactions.filter(t => t.type === 'expense' && (t.date || '').startsWith(y)).reduce((s, t) => s + Number(t.amount || 0), 0);
  return { feeSum, incOther, totalIncome: feeSum + incOther, totalExpense };
};
const buildCombinedLedger = () => [
  ...state.payments.map(p => ({ kind: 'fee', id: p.id, date: p.payDate || `${p.month}-01`, type: 'income', category: '회비', desc: `${getMemberName(p.memberId)} (${p.month} 회비)`, memo: p.memo || '', amount: Number(p.amount || 0) })),
  ...state.transactions.map(t => ({ kind: 'tx', id: t.id, date: t.date, type: t.type, category: t.category || (t.type === 'income' ? '기타수입' : '기타지출'), desc: t.desc || '', memo: t.memo || '', amount: Number(t.amount || 0) }))
].sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));

const saveState = async (msg) => {
  if (!isDataLoaded || !mainDocRef) return;
  state.members = sortMembers(state.members);
  state.settings.categories.income = sortKo(state.settings.categories.income);
  state.settings.categories.expense = sortKo(state.settings.categories.expense);
  setSyncBadge('saving');
  try {
    await setDoc(mainDocRef, state);
    setSyncBadge('ok');
    if (msg) toast(msg);
  } catch (err) {
    console.error(err);
    setSyncBadge('error');
    showAlert('저장에 실패했습니다. 네트워크 연결 또는 보안 규칙을 확인해 주세요.\n' + (err.message || ''), '저장 오류');
  }
};
const saveBackups = async () => {
  if (!backupDocRef) return;
  try {
    autoBackups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    autoBackups = autoBackups.slice(0, 3);
    await setDoc(backupDocRef, { items: autoBackups });
  } catch (err) { console.error(err); }
};
const addAutoBackupEntry = async (kind = 'auto') => {
  const n = new Date();
  const stamp = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')} ${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}:${String(n.getSeconds()).padStart(2, '0')}`;
  autoBackups.unshift({ id: uid(), kind, ym: getCurrentYM(), createdAt: stamp, data: JSON.parse(JSON.stringify(state)) });
  await saveBackups();
  renderBackups();
};
const checkMonthlyAutoBackup = async () => {
  const curYM = getCurrentYM();
  const hasData = state.members.length || state.payments.length || state.transactions.length || Number(state.settings.initialBalance);
  if (hasData && !autoBackups.some(b => b.kind === 'auto' && b.ym === curYM)) await addAutoBackupEntry('auto');
};

const renderAll = () => { renderTabNav(); renderDashboard(); renderFees(); populateLedgerYears(); renderLedger(); renderSettings(); };
const renderTabNav = () => {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    const on = btn.dataset.tab === ui.tab;
    btn.className = `tab-btn px-3.5 py-2.5 text-sm font-medium border-b-2 transition whitespace-nowrap cursor-pointer ${on ? 'border-sky-400 text-sky-400' : 'border-transparent text-slate-400 hover:text-slate-200'}`;
  });
  ['dashboard', 'fees', 'ledger', 'settings'].forEach(t => $(`tab-${t}`).classList.toggle('hidden', t !== ui.tab));
};

const renderDashboard = () => {
  const ym = ui.dashMonth, yStr = ym.slice(0, 4), mNum = Number(ym.slice(5, 7));
  $('dash-month-picker').value = ym;
  const sums = getYearSums(yStr);
  $('dash-balance').textContent = fmtKRW(getTotalBalance());
  $('dash-income-label').textContent = `${yStr}년 총수입`;
  $('dash-income').textContent = fmtKRW(sums.totalIncome);
  $('dash-expense-label').textContent = `${yStr}년 총지출`;
  $('dash-expense').textContent = fmtKRW(sums.totalExpense);

  let target = 0, paid = 0, unpaid = 0, paused = 0;
  const unpaidNames = [];
  for (const m of sortMembers(state.members)) {
    const st = getMemberMonthStatus(m, ym).status;
    if (st === 'paid') { paid++; target++; }
    else if (st === 'unpaid') { unpaid++; target++; unpaidNames.push(m.name); }
    else if (st === 'paused') paused++;
  }
  const rate = target > 0 ? Math.round((paid / target) * 100) : 0;
  $('dash-target-cnt').textContent = `${target}명`;
  $('dash-paid-cnt').textContent = `${paid}명`;
  $('dash-unpaid-cnt').textContent = `${unpaid}명`;
  $('dash-paused-cnt').textContent = `${paused}명`;
  $('dash-rate-text').textContent = `${rate}%`;
  $('dash-rate-bar').style.width = `${rate}%`;
  $('dash-unpaid-title').textContent = `${mNum}월 미납 회원`;
  $('dash-unpaid-list').innerHTML = target === 0
    ? '<span class="text-slate-400">납부 대상 회원이 없습니다.</span>'
    : unpaidNames.length === 0
      ? '<span class="text-emerald-400 font-semibold">모든 회원이 납부 했습니다.</span>'
      : unpaidNames.map(n => `<span class="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">${esc(n)}</span>`).join('');

  const recent = buildCombinedLedger().slice(0, 5);
  $('dash-recent-body').innerHTML = recent.length === 0
    ? '<tr><td colspan="5" class="py-8 text-center text-slate-500">등록된 내역이 없습니다.</td></tr>'
    : recent.map(it => `<tr class="hover:bg-slate-800/40">
        <td class="py-2.5 px-2 text-center text-slate-300 tabular">${esc(it.date)}</td>
        <td class="py-2.5 px-2 text-center"><span class="text-[11px] px-2 py-0.5 rounded-full ${it.type === 'income' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'}">${it.type === 'income' ? '수입' : '지출'}</span></td>
        <td class="py-2.5 px-2 text-center text-slate-300">${esc(it.category)}</td>
        <td class="py-2.5 px-2 text-left sm:text-center text-slate-200 truncate max-w-[200px]">${esc(it.desc)}</td>
        <td class="py-2.5 px-2 text-center font-semibold tabular ${it.type === 'income' ? 'text-emerald-400' : 'text-rose-400'}">${it.type === 'income' ? '+' : '-'}${it.amount.toLocaleString('ko-KR')}원</td>
      </tr>`).join('');

  $('dash-recent-cards').innerHTML = recent.length === 0
    ? '<div class="py-6 text-center text-xs text-slate-500">등록된 내역이 없습니다.</div>'
    : recent.map(it => `
      <div class="bg-slate-950/50 border border-slate-800 rounded-xl p-3 space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="text-[11px] text-slate-400 tabular shrink-0">${esc(it.date)}</span>
            <span class="text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${it.type === 'income' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'}">${it.type === 'income' ? '수입' : '지출'}</span>
            <span class="text-[11px] text-slate-400 truncate">${esc(it.category)}</span>
          </div>
          <span class="text-xs font-bold tabular shrink-0 ${it.type === 'income' ? 'text-emerald-400' : 'text-rose-400'}">${it.type === 'income' ? '+' : '-'}${it.amount.toLocaleString('ko-KR')}원</span>
        </div>
        <div class="text-xs text-slate-200 leading-snug break-words">${esc(it.desc)}${it.memo ? `<span class="text-[11px] text-slate-500 ml-1">(${esc(it.memo)})</span>` : ''}</div>
      </div>`).join('');
};

const renderFees = () => {
  const yStr = String(ui.feeYear), curYM = getCurrentYM();
  $('fee-year-label').textContent = `${ui.feeYear}년`;
  $('fee-current-amount-badge').textContent = `월 회비 ${fmtKRW(getFeeForMonth(`${yStr}-12`))}`;
  const showInactive = $('fee-show-inactive').checked;
  const members = sortMembers(state.members).filter(m => {
    if (showInactive) return true;
    const hasPay = state.payments.some(p => p.memberId === m.id && p.month.startsWith(yStr));
    const hasAct = Array.from({ length: 12 }, (_, i) => `${yStr}-${String(i + 1).padStart(2, '0')}`)
      .some(ym => ['paid', 'unpaid', 'paused'].includes(getMemberMonthStatus(m, ym).status));
    return hasPay || hasAct;
  });

  const cntEl = $('fee-member-count');
  if (cntEl) cntEl.textContent = `총 ${members.length}명`;

  const body = $('fee-matrix-body');
  if (!members.length) {
    body.innerHTML = '<tr><td colspan="16" class="py-10 text-center text-slate-500">표시할 회원이 없습니다. [설정 → 회원 관리]에서 회원을 추가해 주세요.</td></tr>';
    return;
  }

  body.innerHTML = members.map((m, idx) => {
    let sum = 0;
    const monthInfos = Array.from({ length: 12 }, (_, moIdx) => {
      const ym = `${yStr}-${String(moIdx + 1).padStart(2, '0')}`;
      return { ym, info: getMemberMonthStatus(m, ym) };
    });

    const dueMonths = monthInfos.filter(x => (x.info.status === 'paid' || x.info.status === 'unpaid') && x.ym <= curYM);
    const unpaidDue = dueMonths.filter(x => x.info.status === 'unpaid');
    const allTarget = monthInfos.filter(x => x.info.status === 'paid' || x.info.status === 'unpaid');
    const paidAll = monthInfos.filter(x => x.info.status === 'paid');

    let statusBadge = '<span class="text-slate-500 matrix-cell">-</span>';
    if (unpaidDue.length > 0) {
      statusBadge = '<span class="inline-block px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold matrix-cell whitespace-nowrap">납부중</span>';
    } else if (dueMonths.length > 0) {
      statusBadge = '<span class="inline-block px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold matrix-cell whitespace-nowrap">납부 완료</span>';
    } else if (paidAll.length > 0) {
      statusBadge = paidAll.length >= allTarget.length
        ? '<span class="inline-block px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold matrix-cell whitespace-nowrap">납부 완료</span>'
        : '<span class="inline-block px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold matrix-cell whitespace-nowrap">납부중</span>';
    }

    const cells = monthInfos.map(({ ym, info }) => {
      if (info.status === 'paid') {
        sum += Number(info.payment.amount || 0);
        const tip = `${info.payment.payDate} · ${fmtKRW(info.payment.amount)}${info.payment.memo ? ' · ' + info.payment.memo : ''}`;
        return `<td class="p-0.5 border-b border-r border-slate-800/70"><button onclick="app.confirmCancelPayment('${info.payment.id}')" title="${esc(tip)}" class="w-full py-2 px-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 matrix-cell tabular whitespace-nowrap transition cursor-pointer">${esc(shortDate(info.payment.payDate))}</button></td>`;
      }
      if (info.status === 'paused') {
        return `<td class="p-0.5 border-b border-r border-slate-800/70"><div title="${esc(info.pause?.reason || '면제')}" class="w-full py-2 px-0.5 rounded bg-amber-500/10 border border-amber-500/25 text-amber-300 matrix-cell whitespace-nowrap">면제</div></td>`;
      }
      if (info.status === 'unpaid') {
        const due = ym <= curYM;
        return `<td class="p-0.5 border-b border-r border-slate-800/70"><button onclick="app.openPaymentModal('${m.id}','${ym}')" class="w-full py-2 px-0.5 rounded transition matrix-cell whitespace-nowrap cursor-pointer ${due ? 'bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300' : 'bg-slate-800/40 hover:bg-slate-700/60 border border-slate-700/50 text-slate-500'}">${due ? '미납' : '-'}</button></td>`;
      }
      const lbl = info.status === 'before-join' ? '-' : (info.status === 'left' ? '탈퇴' : '미대상');
      return `<td class="p-0.5 border-b border-r border-slate-800/70"><div class="w-full py-2 px-0.5 rounded bg-slate-900 text-slate-600 matrix-cell whitespace-nowrap">${lbl}</div></td>`;
    }).join('');

    return `<tr class="hover:bg-slate-800/25">
      <td class="fee-sticky-0 sticky left-0 z-10 py-2 px-0.5 text-slate-400 font-medium tabular matrix-cell border-b border-r border-slate-700/70">${idx + 1}</td>
      <td class="fee-sticky-1 sticky left-[30px] z-10 py-2 px-1 font-semibold text-slate-200 border-b border-r border-slate-700/70 truncate max-w-[60px]" title="${esc(m.name)}">${esc(m.name)}</td>
      <td class="fee-sticky-2 sticky left-[90px] z-10 py-1.5 px-0.5 border-b border-r border-slate-700/70">${statusBadge}</td>
      ${cells}
      <td class="py-2 px-1 font-semibold text-emerald-400 tabular matrix-cell border-b border-slate-800/70 whitespace-nowrap">${sum > 0 ? sum.toLocaleString('ko-KR') : '-'}</td>
    </tr>`;
  }).join('');
};

const populateLedgerYears = () => {
  const sel = $('ledger-year-input');
  const set = new Set([
    Number(getCurrentYM().slice(0, 4)),
    Number((state.settings.startYearMonth || '2026-01').slice(0, 4)),
    Number(ui.ledgerYear || getCurrentYM().slice(0, 4))
  ]);
  state.payments.forEach(p => { if (p.payDate) set.add(Number(p.payDate.slice(0, 4))); if (p.month) set.add(Number(p.month.slice(0, 4))); });
  state.transactions.forEach(t => { if (t.date) set.add(Number(t.date.slice(0, 4))); });
  const years = [...set].filter(Boolean).sort((a, b) => b - a);
  sel.innerHTML = years.map(y => `<option value="${y}">${y}년</option>`).join('');
  sel.value = String(ui.ledgerYear || years[0] || 2026);
};

const renderLedger = () => {
  const mode = $('ledger-period-mode').value;
  $('ledger-month-wrap').classList.toggle('hidden', mode !== 'month');
  $('ledger-year-wrap').classList.toggle('hidden', mode !== 'year');
  $('ledger-range-wrap').classList.toggle('hidden', mode !== 'range');
  document.querySelectorAll('.ltype-btn').forEach(btn => {
    btn.className = `ltype-btn px-3 py-1 text-xs font-medium rounded-md transition cursor-pointer ${btn.dataset.ltype === ui.ledgerType ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'}`;
  });

  const qRaw = ui.ledgerQuery.trim();
  const qTokens = qRaw ? qRaw.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const clearBtn = $('ledger-search-clear');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !ui.ledgerQuery);
    clearBtn.classList.toggle('flex', !!ui.ledgerQuery);
  }

  const mVal = $('ledger-month-input').value || getCurrentYM();
  const yVal = $('ledger-year-input').value || String(ui.ledgerYear || getCurrentYM().slice(0, 4));
  const rStart = $('ledger-range-start').value, rEnd = $('ledger-range-end').value;
  const basisYear = mode === 'month' ? mVal.slice(0, 4) : mode === 'year' ? yVal : mode === 'range' ? (rEnd || rStart || getCurrentYM()).slice(0, 4) : getCurrentYM().slice(0, 4);
  const sums = getYearSums(basisYear), diff = sums.totalIncome - sums.totalExpense;
  $('ledger-sum-income-label').textContent = `${basisYear}년 수입 합계`;
  $('ledger-sum-income').textContent = fmtKRW(sums.totalIncome);
  $('ledger-sum-expense-label').textContent = `${basisYear}년 지출 합계`;
  $('ledger-sum-expense').textContent = fmtKRW(sums.totalExpense);
  $('ledger-sum-diff').textContent = `${diff > 0 ? '+' : ''}${fmtKRW(diff)}`;
  $('ledger-sum-diff').className = `text-base sm:text-xl font-bold tabular ${diff >= 0 ? 'text-sky-400' : 'text-rose-400'}`;
  $('ledger-cur-balance').textContent = fmtKRW(getTotalBalance());

  const filtered = buildCombinedLedger().filter(it => {
    if (ui.ledgerType !== 'all' && it.type !== ui.ledgerType) return false;
    const ym = (it.date || '').slice(0, 7);
    if (mode === 'month' && ym !== mVal) return false;
    if (mode === 'year' && !ym.startsWith(yVal)) return false;
    if (mode === 'range' && ((rStart && ym < rStart) || (rEnd && ym > rEnd))) return false;
    if (qTokens.length) {
      const hay = `${it.date} ${it.category} ${it.desc} ${it.memo} ${it.amount} ${it.amount.toLocaleString('ko-KR')}`.toLowerCase();
      if (!qTokens.every(tok => hay.includes(tok))) return false;
    }
    return true;
  });

  const sumEl = $('ledger-search-sum');
  if (sumEl) {
    if (qRaw && filtered.length > 0) {
      const sInc = filtered.filter(x => x.type === 'income').reduce((s, x) => s + x.amount, 0);
      const sExp = filtered.filter(x => x.type === 'expense').reduce((s, x) => s + x.amount, 0);
      const parts = [];
      if (sInc > 0) parts.push(`<span class="text-emerald-400 font-semibold">수입 +${sInc.toLocaleString('ko-KR')}원</span>`);
      if (sExp > 0) parts.push(`<span class="text-rose-400 font-semibold">지출 -${sExp.toLocaleString('ko-KR')}원</span>`);
      sumEl.innerHTML = parts.join(' <span class="text-slate-500">·</span> ');
      sumEl.classList.remove('hidden');
    } else {
      sumEl.innerHTML = '';
      sumEl.classList.add('hidden');
    }
  }

  $('ledger-count-info').textContent = `총 ${filtered.length}건`;
  const visible = filtered.slice(0, ui.ledgerLimit);
  const emptyAllBtn = (qRaw && mode !== 'all')
    ? `<div class="mt-2.5"><button type="button" onclick="app.searchLedgerAllPeriod()" class="text-xs px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/30 font-medium cursor-pointer">전체 기간에서 "${esc(qRaw)}" 검색</button></div>`
    : '';

  $('ledger-body').innerHTML = visible.length === 0
    ? `<tr><td colspan="6" class="py-10 text-center text-slate-500">해당 조건의 내역이 없습니다.${emptyAllBtn}</td></tr>`
    : visible.map(it => `<tr class="hover:bg-slate-800/35">
        <td class="py-2.5 px-2 text-center text-slate-300 tabular">${esc(it.date)}</td>
        <td class="py-2.5 px-2 text-center"><span class="text-[11px] px-2 py-0.5 rounded-full ${it.type === 'income' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'}">${it.type === 'income' ? '수입' : '지출'}</span></td>
        <td class="py-2.5 px-2 text-center text-slate-300">${esc(it.category)}</td>
        <td class="py-2.5 px-2 text-left text-slate-200">${esc(it.desc)}${it.memo ? `<span class="text-[11px] text-slate-500 ml-1">(${esc(it.memo)})</span>` : ''}</td>
        <td class="py-2.5 px-2 text-center font-semibold tabular ${it.type === 'income' ? 'text-emerald-400' : 'text-rose-400'}">${it.type === 'income' ? '+' : '-'}${it.amount.toLocaleString('ko-KR')}원</td>
        <td class="py-2.5 px-2 text-center whitespace-nowrap">${it.kind === 'fee'
          ? `<button onclick="app.confirmCancelPayment('${it.id}')" class="text-[11px] px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-medium cursor-pointer">납부취소</button>`
          : `<button onclick="app.openTxModal('${it.id}')" class="text-[11px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 mr-1 cursor-pointer">수정</button><button onclick="app.confirmDeleteTx('${it.id}')" class="text-[11px] px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 cursor-pointer">삭제</button>`
        }</td>
      </tr>`).join('');

  $('ledger-cards').innerHTML = visible.length === 0
    ? `<div class="bg-slate-900 border border-slate-800 rounded-xl py-10 px-4 text-center text-xs text-slate-500">해당 조건의 내역이 없습니다.${emptyAllBtn}</div>`
    : visible.map(it => `
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="text-xs text-slate-400 tabular shrink-0">${esc(it.date)}</span>
            <span class="text-[11px] px-2 py-0.5 rounded-full shrink-0 ${it.type === 'income' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'}">${it.type === 'income' ? '수입' : '지출'}</span>
            <span class="text-xs text-slate-300 font-medium truncate">${esc(it.category)}</span>
          </div>
          <span class="text-sm font-bold tabular shrink-0 ${it.type === 'income' ? 'text-emerald-400' : 'text-rose-400'}">${it.type === 'income' ? '+' : '-'}${it.amount.toLocaleString('ko-KR')}원</span>
        </div>
        <div class="text-xs text-slate-200 leading-relaxed break-words">
          ${esc(it.desc)}
          ${it.memo ? `<div class="text-[11px] text-slate-500 mt-0.5">메모: ${esc(it.memo)}</div>` : ''}
        </div>
        <div class="flex justify-end gap-1.5 pt-2 border-t border-slate-800">
          ${it.kind === 'fee'
            ? `<button onclick="app.confirmCancelPayment('${it.id}')" class="text-[11px] px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-medium cursor-pointer">납부취소</button>`
            : `<button onclick="app.openTxModal('${it.id}')" class="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer">수정</button><button onclick="app.confirmDeleteTx('${it.id}')" class="text-[11px] px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 cursor-pointer">삭제</button>`
          }
        </div>
      </div>`).join('');

  const remain = filtered.length - visible.length;
  $('ledger-more-wrap').classList.toggle('hidden', remain <= 0);
  if (remain > 0) $('ledger-more-wrap').querySelector('button').textContent = `더보기 (남은 ${remain}건)`;
};

const renderSettings = () => {
  document.querySelectorAll('.stab-btn').forEach(btn => {
    btn.className = `stab-btn px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg transition cursor-pointer ${btn.dataset.stab === ui.settingSubTab ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'}`;
  });
  $('stab-members').classList.toggle('hidden', ui.settingSubTab !== 'members');
  $('stab-config').classList.toggle('hidden', ui.settingSubTab !== 'config');
  renderMembers(); renderConfig(); renderCategories(); renderBackups();
};

const renderMembers = () => {
  const curYM = getCurrentYM(), sorted = sortMembers(state.members);
  const total = sorted.length, targetCnt = sorted.filter(m => isActiveTargetAt(m, curYM)).length;
  document.querySelectorAll('.mfilter-btn').forEach(btn => {
    const f = btn.dataset.mfilter;
    btn.textContent = f === 'all' ? `전체 (${total})` : f === 'target' ? `납부대상 (${targetCnt})` : `미대상 (${total - targetCnt})`;
    btn.className = `mfilter-btn px-3 py-1.5 text-xs font-medium rounded-md transition cursor-pointer ${f === ui.memberFilter ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-slate-200'}`;
  });
  const list = sorted.filter(m => ui.memberFilter === 'all' ? true : ui.memberFilter === 'target' ? isActiveTargetAt(m, curYM) : !isActiveTargetAt(m, curYM));

  $('member-list-body').innerHTML = list.length === 0
    ? '<tr><td colspan="7" class="py-10 text-center text-slate-500">해당 조건의 회원이 없습니다.</td></tr>'
    : list.map((m, idx) => {
        const act = isActiveTargetAt(m, curYM);
        const autoLeft = m.isTarget && m.leaveMonth && curYM >= m.leaveMonth;
        const pCnt = (m.pauses || []).length;
        const pHtml = pCnt > 0
          ? `<button onclick="app.openPauseViewModal('${m.id}')" class="text-[11px] px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-medium transition cursor-pointer">이력 보기 (${pCnt})</button>`
          : '<span class="text-xs text-slate-500">이력 없음</span>';
        return `<tr class="hover:bg-slate-800/35">
          <td class="py-2.5 px-2 text-center text-xs text-slate-400 font-medium tabular">${idx + 1}</td>
          <td class="py-2.5 px-3 text-center font-semibold text-slate-100">${esc(m.name)}</td>
          <td class="py-2.5 px-2 text-center"><span class="text-[11px] px-2 py-0.5 rounded-full ${act ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-700/70 text-slate-300'}">${act ? '납부대상' : '미대상'}</span>${autoLeft ? '<div class="text-[10px] text-amber-400 mt-0.5">탈퇴 전환</div>' : ''}</td>
          <td class="py-2.5 px-2 text-center text-xs text-slate-300 tabular">${esc(m.joinMonth || '-')} ~ ${esc(m.leaveMonth || '')}</td>
          <td class="py-2.5 px-3 text-center">${pHtml}</td>
          <td class="py-2.5 px-3 text-left text-xs text-slate-400">${esc(m.note || '-')}</td>
          <td class="py-2.5 px-2 text-center whitespace-nowrap">
            <button onclick="app.openMemberModal('${m.id}')" class="text-[11px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 mr-1 cursor-pointer">수정</button>
            <button onclick="app.confirmDeleteMember('${m.id}')" class="text-[11px] px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 cursor-pointer">삭제</button>
          </td>
        </tr>`;
      }).join('');

  $('member-cards').innerHTML = list.length === 0
    ? '<div class="bg-slate-900 border border-slate-800 rounded-xl py-10 text-center text-xs text-slate-500">해당 조건의 회원이 없습니다.</div>'
    : list.map((m, idx) => {
        const act = isActiveTargetAt(m, curYM);
        const autoLeft = m.isTarget && m.leaveMonth && curYM >= m.leaveMonth;
        const pCnt = (m.pauses || []).length;
        const pHtml = pCnt > 0
          ? `<button onclick="app.openPauseViewModal('${m.id}')" class="text-[11px] px-2.5 py-0.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-medium cursor-pointer">이력 보기 (${pCnt})</button>`
          : '<span class="text-slate-500">이력 없음</span>';
        return `
          <div class="bg-slate-900 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1 rounded-md bg-slate-800 border border-slate-700 text-[11px] font-bold text-slate-300 tabular shrink-0">${idx + 1}</span>
                <span class="text-sm font-bold text-slate-100 truncate">${esc(m.name)}</span>
                <span class="text-[11px] px-2 py-0.5 rounded-full shrink-0 ${act ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-700/70 text-slate-300'}">${act ? '납부대상' : '미대상'}</span>
                ${autoLeft ? '<span class="text-[10px] text-amber-400 shrink-0">탈퇴 전환</span>' : ''}
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button onclick="app.openMemberModal('${m.id}')" class="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer">수정</button>
                <button onclick="app.confirmDeleteMember('${m.id}')" class="text-[11px] px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 cursor-pointer">삭제</button>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800 text-xs">
              <div>
                <div class="text-[11px] text-slate-400 mb-0.5">가입월 / 탈퇴월</div>
                <div class="text-slate-200 tabular">${esc(m.joinMonth || '-')} ~ ${esc(m.leaveMonth || '')}</div>
              </div>
              <div>
                <div class="text-[11px] text-slate-400 mb-0.5">중지기간(면제)</div>
                <div>${pHtml}</div>
              </div>
            </div>
            ${m.note ? `<div class="text-xs text-slate-400 pt-1.5 border-t border-slate-800/70"><span class="text-slate-500 mr-1">비고:</span>${esc(m.note)}</div>` : ''}
          </div>`;
      }).join('');
};

const renderConfig = () => {
  $('cfg-start-ym').value = state.settings.startYearMonth || '2026-01';
  setMoneyValue('cfg-initial-balance', state.settings.initialBalance || 0);
  if (!$('cfg-new-fee-amt').value.trim()) setMoneyValue('cfg-new-fee-amt', 0);
  const hist = [...state.settings.feeHistory].sort((a, b) => a.effectiveMonth.localeCompare(b.effectiveMonth));
  $('cfg-fee-history').innerHTML = hist.map((h, i) => `
    <div class="flex items-center justify-between gap-4 bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2 text-xs">
      <div class="tabular text-slate-200 flex items-center gap-4 sm:gap-7">
        <span class="shrink-0"><span class="text-sky-400 font-semibold">${esc(h.effectiveMonth)}</span> 부터</span>
        <span class="shrink-0">월 회비 <span class="font-bold text-slate-100">${fmtKRW(h.amount)}</span></span>
      </div>
      ${hist.length > 1 ? `<button onclick="app.deleteFeeHistory(${i})" class="text-[11px] text-rose-400 hover:text-rose-300 shrink-0 cursor-pointer">삭제</button>` : '<span class="text-[10px] text-slate-500 shrink-0">기본</span>'}
    </div>`).join('');
};

const syncCategoryAccordion = () => {
  ['income', 'expense'].forEach(type => {
    const body = $(`cat-${type}-body`);
    const arrow = $(`cat-${type}-arrow`);
    const open = !!ui.catOpen[type];
    body.className = `${open ? 'block' : 'hidden sm:block'} mt-3 space-y-3`;
    if (arrow) arrow.textContent = open ? '접기 ▴' : '펼치기 ▾';
  });
};

const renderCategories = () => {
  ['income', 'expense'].forEach(type => {
    state.settings.categories[type] = sortKo(state.settings.categories[type] || []);
    const arr = state.settings.categories[type];
    const cntEl = $(`cat-${type}-count`);
    if (cntEl) cntEl.textContent = `(${arr.length})`;
    $(`cat-${type}-list`).innerHTML = arr.map((cat, idx) => `
      <div class="flex items-center gap-1.5">
        <input type="text" id="cat-${type}-${idx}" value="${esc(cat)}" class="flex-1 min-w-0 bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-100" />
        <button onclick="app.renameCategory('${type}', ${idx})" class="text-[11px] px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 shrink-0 cursor-pointer">변경</button>
        <button onclick="app.deleteCategory('${type}', ${idx})" class="text-[11px] px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 shrink-0 cursor-pointer">삭제</button>
      </div>`).join('');
  });
  syncCategoryAccordion();
};

const renderBackups = () => {
  const el = $('auto-backup-list');
  if (!autoBackups?.length) {
    el.innerHTML = '<div class="text-xs text-slate-500 py-3 text-center bg-slate-950/40 border border-slate-800 rounded-lg">아직 저장된 백업이 없습니다.</div>';
    return;
  }
  el.innerHTML = autoBackups.map(b => `
    <div class="flex flex-wrap items-center justify-between gap-2 bg-slate-950/50 border border-slate-800 rounded-lg px-3 py-2 text-xs">
      <div class="flex flex-wrap items-center gap-2">
        <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold ${b.kind === 'manual' ? 'bg-sky-500/15 text-sky-300' : 'bg-emerald-500/15 text-emerald-300'}">${b.kind === 'manual' ? '수동 백업' : '월초 자동'}</span>
        <span class="text-slate-200 tabular">${esc(b.createdAt)}</span>
        <span class="text-slate-500">회원 ${b.data?.members?.length || 0} · 납부 ${b.data?.payments?.length || 0} · 내역 ${b.data?.transactions?.length || 0}</span>
      </div>
      <div class="flex gap-1.5">
        <button onclick="app.downloadBackupEntry('${b.id}')" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 cursor-pointer">다운로드</button>
        <button onclick="app.confirmRestoreBackup('${b.id}')" class="px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 cursor-pointer">복원</button>
      </div>
    </div>`).join('');
};

const computeAllocation = (memberId, startYM, totalAmount) => {
  const m = state.members.find(x => x.id === memberId);
  if (!m) return { ok: false, error: '회원을 선택해 주세요.' };
  if (!startYM) return { ok: false, error: '적용 시작월을 입력해 주세요.' };
  let rem = parseMoney(totalAmount);
  if (rem <= 0) return { ok: false, error: '납부 금액을 0원보다 크게 입력해 주세요.' };

  let cur = startYM;
  const items = [], skipped = [], duplicates = [];
  for (let i = 0; i < 120 && rem > 0; i++) {
    if (cur < (m.joinMonth || '2000-01')) { skipped.push(`${cur}(미가입)`); cur = addMonths(cur, 1); continue; }
    if (m.leaveMonth && cur >= m.leaveMonth) return { ok: false, error: `${cur}부터 탈퇴(미대상) 상태입니다. 탈퇴월 전까지만 등록할 수 있습니다.` };
    const pause = getPauseForMonth(m, cur);
    if (pause) { skipped.push(`${cur}(면제${pause.reason ? ':' + pause.reason : ''})`); cur = addMonths(cur, 1); continue; }
    if (state.payments.some(p => p.memberId === m.id && p.month === cur)) { duplicates.push(cur); cur = addMonths(cur, 1); continue; }
    const fee = getFeeForMonth(cur);
    const alloc = rem >= fee ? fee : rem;
    items.push({ month: cur, amount: alloc });
    rem -= alloc;
    cur = addMonths(cur, 1);
  }
  if (duplicates.length) return { ok: false, duplicate: true, error: `${m.name}님의 ${duplicates.join(', ')} 회비가 이미 등록되어 있습니다.\n적용 시작월 또는 금액을 확인해 주세요.` };
  if (rem > 0) return { ok: false, error: '배정 가능한 개월 수가 부족합니다. 중지기간이나 탈퇴월을 확인해 주세요.' };
  return { ok: true, items, skipped };
};

const downloadJson = (obj, filename) => {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
};

window.app = {
  async logout() { if (unsubMain) { unsubMain(); unsubMain = null; } isDataLoaded = false; await signOut(fbAuth); },
  switchTab(t) { ui.tab = t; if (t === 'ledger') ui.ledgerLimit = getLedgerPageSize(); renderAll(); },
  switchSettingSubTab(s) { ui.settingSubTab = s; renderSettings(); },
  closeModal(id) { $(id).classList.add('hidden'); },
  onDashMonthChange(v) { if (v) { ui.dashMonth = v; renderDashboard(); } },
  shiftDashMonth(delta) {
    ui.dashMonth = addMonths(ui.dashMonth || getCurrentYM(), delta);
    renderDashboard();
  },
  changeFeeYear(d) { ui.feeYear += d; renderFees(); },
  renderFees,
  onLedgerFilterChange(reset) {
    const ySel = $('ledger-year-input').value;
    if (ySel) ui.ledgerYear = Number(ySel);
    if (reset) ui.ledgerLimit = getLedgerPageSize();
    renderLedger();
  },
  onLedgerSearch(val) {
    ui.ledgerQuery = String(val ?? '');
    ui.ledgerLimit = getLedgerPageSize();
    renderLedger();
  },
  clearLedgerSearch() {
    ui.ledgerQuery = '';
    $('ledger-search-input').value = '';
    ui.ledgerLimit = getLedgerPageSize();
    renderLedger();
    $('ledger-search-input').focus();
  },
  searchLedgerAllPeriod() {
    $('ledger-period-mode').value = 'all';
    ui.ledgerLimit = getLedgerPageSize();
    renderLedger();
  },
  shiftLedgerMonth(delta) {
    const cur = $('ledger-month-input').value || getCurrentYM();
    $('ledger-month-input').value = addMonths(cur, delta);
    ui.ledgerLimit = getLedgerPageSize();
    renderLedger();
  },
  shiftLedgerYear(delta) {
    ui.ledgerYear = Number($('ledger-year-input').value || ui.ledgerYear || getCurrentYM().slice(0, 4)) + delta;
    populateLedgerYears();
    ui.ledgerLimit = getLedgerPageSize();
    renderLedger();
  },
  setLedgerType(t) { ui.ledgerType = t; ui.ledgerLimit = getLedgerPageSize(); renderLedger(); },
  loadMoreLedger() { ui.ledgerLimit += getLedgerPageSize(); renderLedger(); },
  setMemberFilter(f) { ui.memberFilter = f; renderMembers(); },
  toggleCategoryBox(type) {
    if (!isMobile()) return;
    ui.catOpen[type] = !ui.catOpen[type];
    syncCategoryAccordion();
  },

  openPauseViewModal(memberId) {
    const m = state.members.find(x => x.id === memberId);
    if (!m) return;
    $('pause-view-title').textContent = `${m.name}님 중지기간(면제) 이력`;
    const pauses = [...(m.pauses || [])].sort((a, b) => (a.startMonth || '').localeCompare(b.startMonth || ''));
    $('pause-view-list').innerHTML = pauses.length === 0
      ? '<div class="text-xs text-slate-500 py-6 text-center">등록된 중지기간 이력이 없습니다.</div>'
      : pauses.map((p, i) => `
          <div class="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-0.5">
            <div class="text-xs sm:text-sm font-semibold text-amber-300 tabular">${i + 1}. ${esc(p.startMonth)} ~ ${esc(p.endMonth)} <span class="text-[11px] font-normal text-slate-400">(${countMonths(p.startMonth, p.endMonth)}개월)</span></div>
            <div class="text-xs text-slate-300">사유: ${esc(p.reason || '사유 미입력')}</div>
          </div>`).join('');
    $('pause-view-edit-btn').onclick = () => { this.closeModal('modal-pause-view'); this.openMemberModal(memberId); };
    $('modal-pause-view').classList.remove('hidden');
  },

  openPaymentModal(memberId = '', startYM = '') {
    if (!state.members.length) return showAlert('먼저 [설정 → 회원 관리]에서 회원을 추가해 주세요.');
    const sorted = sortMembers(state.members);
    $('pay-member').innerHTML = sorted.map(m => `<option value="${m.id}">${esc(m.name)}${m.isTarget ? '' : ' (미대상)'}</option>`).join('');
    $('pay-member').value = memberId || (sorted.find(m => isActiveTargetAt(m, getCurrentYM()))?.id || sorted[0].id);
    const ym = startYM || getCurrentYM();
    $('pay-date').value = getLocalToday();
    $('pay-start-ym').value = ym;
    setMoneyValue('pay-amount', getFeeForMonth(ym));
    $('pay-memo').value = '';
    this.updatePaymentPreview();
    $('modal-payment').classList.remove('hidden');
  },
  setPayMonths(cnt) {
    const m = state.members.find(x => x.id === $('pay-member').value);
    let cur = $('pay-start-ym').value || getCurrentYM(), sum = 0, got = 0;
    for (let i = 0; i < 60 && got < cnt; i++) {
      if (m && getPauseForMonth(m, cur)) { cur = addMonths(cur, 1); continue; }
      sum += getFeeForMonth(cur); got++; cur = addMonths(cur, 1);
    }
    setMoneyValue('pay-amount', sum);
    this.updatePaymentPreview();
  },
  updatePaymentPreview() {
    const res = computeAllocation($('pay-member').value, $('pay-start-ym').value, $('pay-amount').value);
    $('pay-preview').innerHTML = !res.ok
      ? `<div class="text-rose-300 font-medium whitespace-pre-line">${esc(res.error)}</div>`
      : `<div class="text-emerald-300 font-semibold">배정 예정 (${res.items.length}개월)</div>
         <div class="flex flex-wrap gap-1 pt-1">${res.items.map(it => `<span class="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 tabular">${it.month} (${it.amount.toLocaleString('ko-KR')})</span>`).join('')}</div>
         ${res.skipped.length ? `<div class="text-amber-300 pt-1 text-[11px]">건너뜀: ${esc(res.skipped.join(', '))}</div>` : ''}`;
  },
  async submitPayment() {
    const memberId = $('pay-member').value, payDate = $('pay-date').value || getLocalToday();
    const startYM = $('pay-start-ym').value, amount = parseMoney($('pay-amount').value), memo = $('pay-memo').value.trim();
    const res = computeAllocation(memberId, startYM, amount);
    if (!res.ok) return showAlert(res.error, res.duplicate ? '중복 납부 안내' : '입력 확인');
    res.items.forEach(it => state.payments.push({ id: uid(), memberId, month: it.month, amount: it.amount, payDate, memo }));
    this.closeModal('modal-payment');
    renderAll();
    await saveState(`${res.items.length}개월 회비 납부가 등록되었습니다.`);
  },
  confirmCancelPayment(id) {
    const p = state.payments.find(x => x.id === id);
    if (!p) return;
    showConfirm(`${getMemberName(p.memberId)}님의 ${p.month} 회비 납부(${fmtKRW(p.amount)}, 납부일: ${p.payDate})를 취소하시겠습니까?`, async () => {
      state.payments = state.payments.filter(x => x.id !== id);
      renderAll();
      await saveState('회비 납부가 취소되었습니다.');
    }, '납부 취소 확인');
  },

  openTxModal(editId = '') {
    $('tx-edit-id').value = editId;
    if (editId) {
      const tx = state.transactions.find(t => t.id === editId);
      if (!tx) return;
      $('tx-modal-title').textContent = '수입·지출 수정';
      this.setTxModalType(tx.type, tx.category);
      $('tx-date').value = tx.date;
      $('tx-desc').value = tx.desc || '';
      setMoneyValue('tx-amount', tx.amount);
      $('tx-memo').value = tx.memo || '';
    } else {
      $('tx-modal-title').textContent = '수입·지출 등록';
      this.setTxModalType('expense');
      $('tx-date').value = getLocalToday();
      $('tx-desc').value = '';
      setMoneyValue('tx-amount', 0);
      $('tx-memo').value = '';
    }
    $('modal-tx').classList.remove('hidden');
  },
  setTxModalType(type, keepCat = '') {
    ui.txModalType = type;
    $('tx-type-expense').className = `py-2 rounded-lg border font-semibold text-xs sm:text-sm transition cursor-pointer ${type === 'expense' ? 'bg-rose-500/20 border-rose-500/50 text-rose-300' : 'bg-slate-800 border-slate-700 text-slate-400'}`;
    $('tx-type-income').className = `py-2 rounded-lg border font-semibold text-xs sm:text-sm transition cursor-pointer ${type === 'income' ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' : 'bg-slate-800 border-slate-700 text-slate-400'}`;
    const cats = sortKo(state.settings.categories[type] || []);
    const list = keepCat && !cats.includes(keepCat) ? [keepCat, ...cats] : cats;
    $('tx-category').innerHTML = list.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    if (keepCat) {
      $('tx-category').value = keepCat;
    } else {
      const defCat = type === 'expense' ? '식비' : '통장이자';
      if (list.includes(defCat)) $('tx-category').value = defCat;
    }
  },
  async submitTx() {
    const editId = $('tx-edit-id').value, type = ui.txModalType;
    const date = $('tx-date').value || getLocalToday(), category = $('tx-category').value;
    const desc = $('tx-desc').value.trim(), amount = parseMoney($('tx-amount').value), memo = $('tx-memo').value.trim();
    if (!desc) return showAlert('내용을 입력해 주세요.');
    if (amount <= 0) return showAlert('금액을 0원보다 크게 입력해 주세요.');
    if (editId) {
      const idx = state.transactions.findIndex(t => t.id === editId);
      if (idx >= 0) state.transactions[idx] = { id: editId, type, date, category, desc, amount, memo };
    } else state.transactions.push({ id: uid(), type, date, category, desc, amount, memo });
    this.closeModal('modal-tx');
    renderAll();
    await saveState(editId ? '내역이 수정되었습니다.' : '내역이 등록되었습니다.');
  },
  confirmDeleteTx(id) {
    const tx = state.transactions.find(t => t.id === id);
    if (!tx) return;
    showConfirm(`"${tx.desc}" (${fmtKRW(tx.amount)}) 내역을 삭제하시겠습니까?`, async () => {
      state.transactions = state.transactions.filter(t => t.id !== id);
      renderAll();
      await saveState('내역이 삭제되었습니다.');
    }, '내역 삭제 확인');
  },

  openMemberModal(editId = '') {
    $('mem-edit-id').value = editId;
    this.togglePauseForm(false);
    if (editId) {
      const m = state.members.find(x => x.id === editId);
      if (!m) return;
      $('mem-modal-title').textContent = '회원 정보 수정';
      $('mem-name').value = m.name; $('mem-target').value = String(m.isTarget !== false);
      $('mem-join').value = m.joinMonth || state.settings.startYearMonth;
      $('mem-leave').value = m.leaveMonth || ''; $('mem-note').value = m.note || '';
      ui.draftPauses = JSON.parse(JSON.stringify(m.pauses || []));
    } else {
      $('mem-modal-title').textContent = '회원 추가';
      $('mem-name').value = ''; $('mem-target').value = 'true';
      $('mem-join').value = state.settings.startYearMonth || '2026-01';
      $('mem-leave').value = ''; $('mem-note').value = '';
      ui.draftPauses = [];
    }
    this.renderDraftPauses();
    $('modal-member').classList.remove('hidden');
  },
  togglePauseForm(force) {
    const form = $('pause-add-form'), btn = $('btn-toggle-pause-form');
    const open = typeof force === 'boolean' ? force : form.classList.contains('hidden');
    form.classList.toggle('hidden', !open);
    btn.textContent = open ? '입력 닫기' : '+ 모임비 중지기간 추가';
    if (!open) { $('pause-start').value = ''; $('pause-end').value = ''; $('pause-reason').value = ''; }
  },
  renderDraftPauses() {
    const el = $('mem-pause-list');
    if (!ui.draftPauses.length) { el.innerHTML = '<div class="text-xs text-slate-500 py-1">등록된 중지기간이 없습니다.</div>'; return; }
    ui.draftPauses.sort((a, b) => a.startMonth.localeCompare(b.startMonth));
    el.innerHTML = ui.draftPauses.map((p, i) => `
      <div class="flex items-center justify-between bg-slate-800/70 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs">
        <span class="text-amber-300 tabular">${esc(p.startMonth)} ~ ${esc(p.endMonth)} <span class="text-slate-300">${esc(p.reason || '')}</span></span>
        <button type="button" onclick="app.removeDraftPause(${i})" class="text-rose-400 hover:text-rose-300 cursor-pointer">삭제</button>
      </div>`).join('');
  },
  addDraftPause() {
    const s = $('pause-start').value, e = $('pause-end').value, r = $('pause-reason').value.trim();
    if (!s || !e) return showAlert('중지 시작월과 종료월을 모두 선택해 주세요.');
    if (s > e) return showAlert('시작월은 종료월보다 이후일 수 없습니다.');
    ui.draftPauses.push({ startMonth: s, endMonth: e, reason: r });
    this.togglePauseForm(false);
    this.renderDraftPauses();
  },
  removeDraftPause(i) { ui.draftPauses.splice(i, 1); this.renderDraftPauses(); },
  async submitMember() {
    const editId = $('mem-edit-id').value, name = $('mem-name').value.trim();
    const isTarget = $('mem-target').value === 'true', joinMonth = $('mem-join').value || state.settings.startYearMonth;
    const leaveMonth = $('mem-leave').value || '', note = $('mem-note').value.trim();
    if (!name) return showAlert('회원 이름을 입력해 주세요.');
    if (leaveMonth && leaveMonth < joinMonth) return showAlert('탈퇴월은 가입월보다 빠를 수 없습니다.');
    const obj = { id: editId || uid(), name, isTarget, joinMonth, leaveMonth, note, pauses: ui.draftPauses };
    if (editId) {
      const idx = state.members.findIndex(m => m.id === editId);
      if (idx >= 0) state.members[idx] = obj;
    } else state.members.push(obj);
    this.closeModal('modal-member');
    renderAll();
    await saveState(editId ? '회원 정보가 수정되었습니다.' : '회원이 추가되었습니다.');
  },
  confirmDeleteMember(id) {
    const m = state.members.find(x => x.id === id);
    if (!m) return;
    const cnt = state.payments.filter(p => p.memberId === id).length;
    showConfirm(`"${m.name}" 회원을 삭제하시겠습니까?${cnt ? `\n(※ 납부 기록 ${cnt}건이 있습니다. 삭제 대신 '탈퇴월' 또는 '미대상' 변경을 권장합니다.)` : ''}`, async () => {
      state.members = state.members.filter(x => x.id !== id);
      renderAll();
      await saveState('회원이 삭제되었습니다.');
    }, '회원 삭제 확인');
  },

  async saveBasicSettings() {
    state.settings.startYearMonth = $('cfg-start-ym').value || '2026-01';
    state.settings.initialBalance = parseMoney($('cfg-initial-balance').value, true);
    renderAll();
    await saveState('회비 설정이 저장되었습니다.');
  },
  async addFeeHistory() {
    const ym = $('cfg-new-fee-ym').value, amt = parseMoney($('cfg-new-fee-amt').value);
    if (!ym) return showAlert('적용 시작월을 선택해 주세요.');
    if (amt <= 0) return showAlert('월 회비를 0원보다 크게 입력해 주세요.');
    const idx = state.settings.feeHistory.findIndex(h => h.effectiveMonth === ym);
    if (idx >= 0) state.settings.feeHistory[idx].amount = amt;
    else state.settings.feeHistory.push({ effectiveMonth: ym, amount: amt });
    state.settings.feeHistory.sort((a, b) => a.effectiveMonth.localeCompare(b.effectiveMonth));
    $('cfg-new-fee-ym').value = '';
    setMoneyValue('cfg-new-fee-amt', 0);
    renderAll();
    await saveState('월 회비 변경 이력이 추가되었습니다.');
  },
  async deleteFeeHistory(i) {
    if (state.settings.feeHistory.length <= 1) return;
    state.settings.feeHistory.splice(i, 1);
    renderAll();
    await saveState('월 회비 이력이 삭제되었습니다.');
  },

  async addCategory(type) {
    const inp = $(`cat-${type}-new`), name = inp.value.trim();
    if (!name) return showAlert('카테고리 이름을 입력해 주세요.');
    if (state.settings.categories[type].includes(name)) return showAlert('이미 존재하는 카테고리입니다.');
    state.settings.categories[type] = sortKo([...state.settings.categories[type], name]);
    inp.value = '';
    renderCategories();
    await saveState(`"${name}" 카테고리가 추가되었습니다.`);
  },
  async renameCategory(type, idx) {
    const oldName = state.settings.categories[type][idx], newName = $(`cat-${type}-${idx}`).value.trim();
    if (!newName) return showAlert('카테고리 이름을 비워둘 수 없습니다.');
    if (newName === oldName) return;
    if (state.settings.categories[type].includes(newName)) return showAlert('이미 같은 이름의 카테고리가 존재합니다.');
    state.settings.categories[type][idx] = newName;
    state.settings.categories[type] = sortKo(state.settings.categories[type]);
    let cnt = 0;
    state.transactions.forEach(t => { if (t.type === type && t.category === oldName) { t.category = newName; cnt++; } });
    renderAll();
    await saveState(`"${oldName}" → "${newName}" 변경 완료 (기존 내역 ${cnt}건 함께 변경됨)`);
  },
  deleteCategory(type, idx) {
    const name = state.settings.categories[type][idx];
    if (state.settings.categories[type].length <= 1) return showAlert('최소 1개 이상의 카테고리가 필요합니다.');
    const cnt = state.transactions.filter(t => t.type === type && t.category === name).length;
    showConfirm(`"${name}" 카테고리를 삭제하시겠습니까?${cnt ? `\n(기존 내역 ${cnt}건의 이름은 그대로 유지됩니다.)` : ''}`, async () => {
      state.settings.categories[type].splice(idx, 1);
      renderCategories();
      await saveState(`"${name}" 카테고리가 삭제되었습니다.`);
    }, '카테고리 삭제 확인');
  },

  async backupNow() {
    await addAutoBackupEntry('manual');
    toast('현재 시점의 데이터가 백업되었습니다.');
  },
  async manualBackupJson() {
    downloadJson(state, `동기모임_회비_백업_${getLocalToday().replace(/-/g, '')}.json`);
    await addAutoBackupEntry('manual');
    toast('JSON 백업 파일이 다운로드되었으며, 자동 백업 목록에도 저장되었습니다.');
  },
  importJsonFile(ev) {
    const file = ev.target.files?.[0]; ev.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = JSON.parse(e.target.result);
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.members)) return showAlert('올바른 백업 JSON 파일이 아닙니다.');
        showConfirm('선택한 백업 파일로 현재 모든 데이터를 덮어쓰시겠습니까?', async () => {
          state = normalizeState(parsed);
          renderAll();
          await saveState('백업 파일에서 데이터가 복원되었습니다.');
        }, '데이터 복원 확인');
      } catch { showAlert('파일을 읽는 중 오류가 발생했습니다.'); }
    };
    reader.readAsText(file);
  },
  downloadBackupEntry(id) {
    const b = autoBackups.find(x => x.id === id);
    if (b) downloadJson(b.data, `동기모임_회비_자동백업_${b.createdAt.slice(0, 10).replace(/-/g, '')}.json`);
  },
  confirmRestoreBackup(id) {
    const b = autoBackups.find(x => x.id === id);
    if (!b) return;
    showConfirm(`${b.createdAt} 백업 시점으로 현재 데이터를 복원하시겠습니까?`, async () => {
      state = normalizeState(b.data);
      renderAll();
      await saveState('선택한 백업 시점으로 복원되었습니다.');
    }, '백업 복원 확인');
  },
  exportExcel() {
    if (typeof XLSX === 'undefined') return showAlert('엑셀 라이브러리를 불러오지 못했습니다.');
    const wb = XLSX.utils.book_new(), curYM = getCurrentYM(), dStr = getLocalToday().replace(/-/g, '');
    const ySet = new Set([Number((state.settings.startYearMonth || '2026-01').slice(0, 4)), Number(curYM.slice(0, 4))]);
    state.payments.forEach(p => { if (p.month) ySet.add(Number(p.month.slice(0, 4))); });
    state.transactions.forEach(t => { if (t.date) ySet.add(Number(t.date.slice(0, 4))); });
    state.members.forEach(m => (m.pauses || []).forEach(p => { if (p.startMonth) ySet.add(Number(p.startMonth.slice(0, 4))); if (p.endMonth) ySet.add(Number(p.endMonth.slice(0, 4))); }));
    const years = [...ySet].filter(Boolean).sort((a, b) => a - b);

    const totalFee = state.payments.reduce((s, p) => s + Number(p.amount || 0), 0);
    const totalOther = state.transactions.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount || 0), 0);
    const totalExp = state.transactions.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount || 0), 0);
    const targetCnt = state.members.filter(m => isActiveTargetAt(m, curYM)).length;
    const sumRows = [
      ['동기모임 회비 인수인계 요약 보고서'], ['작성일', getLocalToday()], ['관리 시작월', state.settings.startYearMonth],
      ['초기잔액(2025년 말)', Number(state.settings.initialBalance || 0)], ['누적 회비수입', totalFee], ['누적 기타수입', totalOther],
      ['누적 총지출', totalExp], ['현재 총잔액', getTotalBalance()], ['전체 회원수', state.members.length],
      ['현재 납부대상 인원', targetCnt], ['현재 미대상 인원', state.members.length - targetCnt], [],
      ['연도', '회비수입', '기타수입', '총수입', '총지출', '연간 차액']
    ];
    years.forEach(y => { const ys = getYearSums(String(y)); sumRows.push([`${y}년`, ys.feeSum, ys.incOther, ys.totalIncome, ys.totalExpense, ys.totalIncome - ys.totalExpense]); });
    const ws1 = XLSX.utils.aoa_to_sheet(sumRows);
    ws1['!cols'] = [{ wch: 20 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, ws1, '요약');

    const sorted = sortMembers(state.members);
    const memRows = [['No', '이름', '현재 납부대상', '가입월', '탈퇴월', '중지기간(면제) 이력', '비고']];
    sorted.forEach((m, idx) => memRows.push([
      idx + 1, m.name, isActiveTargetAt(m, curYM) ? '대상' : '미대상', m.joinMonth || '', m.leaveMonth || '',
      (m.pauses || []).map(p => `${p.startMonth}~${p.endMonth}${p.reason ? `(${p.reason})` : ''}`).join(' / '), m.note || ''
    ]));
    const ws2 = XLSX.utils.aoa_to_sheet(memRows);
    ws2['!cols'] = [{ wch: 6 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 42 }, { wch: 24 }];
    XLSX.utils.book_append_sheet(wb, ws2, '회원및중지이력');

    const matRows = [];
    years.forEach((y, yi) => {
      if (yi > 0) matRows.push([]);
      matRows.push([`[${y}년 월별 회비 납부 현황]`]);
      matRows.push(['No', '이름', '상태', '비고', '1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월', '납부합계']);
      sorted.forEach((m, idx) => {
        let ySum = 0;
        const row = [idx + 1, m.name, isActiveTargetAt(m, `${y}-12`) ? '대상' : '미대상', m.note || ''];
        for (let mo = 1; mo <= 12; mo++) {
          const ym = `${y}-${String(mo).padStart(2, '0')}`, info = getMemberMonthStatus(m, ym);
          if (info.status === 'paid') { ySum += Number(info.payment.amount || 0); row.push(`납부(${shortDate(info.payment.payDate)})`); }
          else if (info.status === 'paused') row.push(info.pause?.reason ? `면제(${info.pause.reason})` : '면제');
          else if (info.status === 'unpaid') row.push(ym <= curYM ? '미납' : '');
          else row.push(info.status === 'left' ? '탈퇴' : info.status === 'non-target' ? '미대상' : '미가입');
        }
        row.push(ySum); matRows.push(row);
      });
    });
    const ws3 = XLSX.utils.aoa_to_sheet(matRows);
    ws3['!cols'] = [{ wch: 6 }, { wch: 12 }, { wch: 9 }, { wch: 16 }, ...Array(12).fill({ wch: 13 }), { wch: 12 }];
    XLSX.utils.book_append_sheet(wb, ws3, '월별납부현황');

    const txRows = [['날짜', '구분', '카테고리', '내용', '금액', '메모']];
    buildCombinedLedger().reverse().forEach(it => txRows.push([it.date, it.type === 'income' ? '수입' : '지출', it.category, it.desc, it.type === 'income' ? it.amount : -it.amount, it.memo]));
    const ws4 = XLSX.utils.aoa_to_sheet(txRows);
    ws4['!cols'] = [{ wch: 13 }, { wch: 8 }, { wch: 14 }, { wch: 30 }, { wch: 14 }, { wch: 24 }];
    XLSX.utils.book_append_sheet(wb, ws4, '수입지출내역');

    XLSX.writeFile(wb, `동기모임_회비_인수인계_${dStr}.xlsx`);
    toast('엑셀 파일이 다운로드되었습니다.');
  }
};

// 초기 입력 이벤트·필터 세팅 및 Firebase 실행
bindMoneyInputs();
$('ledger-month-input').value = getCurrentYM();
$('ledger-range-start').value = `${getCurrentYM().slice(0, 4)}-01`;
$('ledger-range-end').value = getCurrentYM();

const isConfigured = firebaseConfig?.apiKey && !firebaseConfig.apiKey.includes('여기에');
if (!isConfigured) {
  $('login-config-warning').classList.remove('hidden');
  $('btn-google-login').disabled = true;
  $('btn-google-login').classList.add('opacity-50', 'cursor-not-allowed');
  showView('view-login');
} else {
  const fbApp = initializeApp(firebaseConfig);
  fbAuth = getAuth(fbApp);
  fbDb = getFirestore(fbApp);
  mainDocRef = doc(fbDb, 'clubData', 'main');
  backupDocRef = doc(fbDb, 'clubData', 'backups');

  $('btn-google-login').addEventListener('click', async () => {
    $('login-error').classList.add('hidden');
    try { await signInWithPopup(fbAuth, new GoogleAuthProvider()); }
    catch (err) { $('login-error').textContent = '로그인에 실패했습니다: ' + (err.message || err.code); $('login-error').classList.remove('hidden'); }
  });

  onAuthStateChanged(fbAuth, async (user) => {
    if (!user) {
      if (unsubMain) { unsubMain(); unsubMain = null; }
      isDataLoaded = false;
      showView('view-login');
      return;
    }
    $('user-email').textContent = user.email || '';
    showView('view-loading');
    try {
      const [mainSnap, backupSnap] = await Promise.all([getDoc(mainDocRef), getDoc(backupDocRef)]);
      state = mainSnap.exists() ? normalizeState(mainSnap.data()) : defaultState();
      if (!mainSnap.exists()) await setDoc(mainDocRef, state);
      autoBackups = (backupSnap.exists() && Array.isArray(backupSnap.data()?.items)) ? backupSnap.data().items : [];
      isDataLoaded = true;
      renderAll();
      showView('view-app');
      setSyncBadge('ok');
      await checkMonthlyAutoBackup();

      if (unsubMain) unsubMain();
      unsubMain = onSnapshot(mainDocRef, (snap) => {
        if (!snap.exists()) return;
        state = normalizeState(snap.data());
        renderAll();
        setSyncBadge('ok');
      }, (err) => { console.error(err); setSyncBadge('error'); });
    } catch (err) {
      console.error(err);
      await signOut(fbAuth);
      $('login-error').textContent = err.code === 'permission-denied'
        ? '접근 권한이 없는 계정입니다. Firestore 보안 규칙에 등록하신 본인 구글 계정으로 로그인해 주세요.'
        : '데이터를 불러오는 중 오류가 발생했습니다: ' + (err.message || err.code);
      $('login-error').classList.remove('hidden');
      showView('view-login');
    }
  });
}
