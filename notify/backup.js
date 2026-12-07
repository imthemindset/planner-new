// Plann-C: backup mensal em planilha no Google Drive (roda todo dia no GitHub Actions; só envia no último dia do mês).
// Segredos: FIREBASE_SERVICE_ACCOUNT (já usado nas notificações), PLANNC_BACKUP_URL e PLANNC_BACKUP_TOKEN (script do Google).
import admin from 'firebase-admin';

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
const URL_ = (process.env.PLANNC_BACKUP_URL || '').trim(), TOKEN = (process.env.PLANNC_BACKUP_TOKEN || '').trim();
const EMAIL = (process.env.PLANNC_BACKUP_EMAIL || 'netozael@gmail.com').trim().toLowerCase();
const FORCE = process.env.FORCE === '1';
if (!sa.project_id) { console.log('FIREBASE_SERVICE_ACCOUNT não configurado.'); process.exit(0); }
if (!URL_ || !TOKEN) { console.log('PLANNC_BACKUP_URL / PLANNC_BACKUP_TOKEN não configurados. Nada a fazer.'); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();

const pad = n => String(n).padStart(2, '0');
const brToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function addMonths(s, n) { const [y, m, d] = s.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)), dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(Math.min(d, dim))}`; }
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const mLabel = m => `${MESES[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const T = { income: 'Receita', expense: 'Despesa', investment: 'Investimento' };
const r2 = n => Math.round((+n || 0) * 100) / 100;

// Qual mês fazer: último dia do mês -> mês atual; dias 1 a 3 sem backup do mês anterior -> mês anterior (recuperação)
const today = brToday(), lastDay = addDays(today, 1).slice(8) === '01';
const user = await admin.auth().getUserByEmail(EMAIL);
const uid = user.uid, logRef = db.collection('backupLog').doc(uid), log = (await logRef.get()).data() || {};
let month = null;
if (FORCE) month = today.slice(0, 7);
else if (lastDay && log.month !== today.slice(0, 7)) month = today.slice(0, 7);
else if (+today.slice(8) <= 3) { const pm = addMonths(today.slice(0, 7) + '-01', -1).slice(0, 7); if (log.month !== pm && (log.month || '') < pm) month = pm; }
if (!month) { console.log(`Hoje (${today}) não é dia de backup.`); process.exit(0); }

const [txS, gS, stS] = await Promise.all([
  db.collection('transactions').where('userId', '==', uid).get(),
  db.collection('goals').where('userId', '==', uid).get(),
  db.collection('userSettings').doc(uid).get()]);
const st = stS.data() || {}, cards = st.cards || [], accounts = st.accounts || [];
const tx = txS.docs.map(d => ({ id: d.id, ...d.data() })).map(t => ({ ...t, amount: r2(t.amount), date: String(t.date || '').slice(0, 10), status: t.status === 'pending' ? 'pending' : 'paid' }))
  .filter(t => /^\d{4}-\d{2}-\d{2}$/.test(t.date)).sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
const goals = gS.docs.map(d => d.data());
const mainCard = cards.find(c => c.main) || cards[0] || null;
const cardOf = t => t.accountId ? cards.find(c => c.id === t.accountId) : (t.payment === 'Crédito' && t.type === 'expense' ? mainCard : null);
const accName = t => { const a = [...accounts, ...cards].find(x => x.id === t.accountId); return a ? a.name : (cardOf(t) || {}).name || ''; };
const ms = Math.min(28, Math.max(1, +(st.prefs && st.prefs.monthStart) || 1));
const range = m => { const start = `${m}-${pad(ms)}`; return { start, end: addDays(addMonths(start, 1), -1) }; };
const inM = (t, m) => { const r = range(m); return t.date >= r.start && t.date <= r.end; };
const sums = l => { const s = { income: 0, expense: 0, investment: 0, pend: 0 }; l.forEach(t => { if (t.type === 'income' && cardOf(t)) { s.expense = r2(s.expense - t.amount); return; } s[t.type] = r2((s[t.type] || 0) + t.amount); if (t.status === 'pending' && t.type !== 'income') s.pend = r2(s.pend + t.amount); }); return s; };

const mt = tx.filter(t => inM(t, month)), s = sums(mt), R = range(month);
const cat = {}; mt.filter(t => t.type === 'expense').forEach(t => { cat[t.category || 'Outros'] = r2((cat[t.category || 'Outros'] || 0) + t.amount); });
const catRows = Object.entries(cat).sort((a, b) => b[1] - a[1]);
const resumo = [
  ['Backup gerado em', new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })],
  ['Mês do backup', `${mLabel(month)} (${R.start.split('-').reverse().join('/')} a ${R.end.split('-').reverse().join('/')})`],
  ['Total de lançamentos no app', tx.length],
  [`Resumo de ${mLabel(month)}`],
  ['Receitas', s.income], ['Despesas', s.expense], ['Investido', s.investment], ['Saldo do mês', r2(s.income - s.expense - s.investment)], ['Ainda a pagar (pendente)', s.pend],
  ...(catRows.length ? [['Despesas por categoria'], ...catRows] : []),
  ...(cards.length ? [['Cartões de crédito (pendente em fatura)'], ...cards.map(c => [c.name, r2(tx.filter(t => (cardOf(t) || {}).id === c.id && t.status === 'pending').reduce((a, t) => a + (t.type === 'income' ? -t.amount : t.amount), 0))])] : [])
];

const months = [...new Set(tx.map(t => t.date.slice(0, 7)))].sort().reverse();
const mesAMes = months.map(m => { const x = sums(tx.filter(t => t.date.slice(0, 7) === m)); return [mLabel(m), x.income, x.expense, x.investment, r2(x.income - x.expense - x.investment)]; });

const lanc = tx.map(t => [t.date, T[t.type] || t.type, t.category || '', t.description || '', t.type === 'income' ? t.amount : -t.amount, t.status === 'pending' ? 'Pendente' : 'Pago',
  t.payment || '', accName(t), t.installment ? `${t.installment.n}/${t.installment.of}` : '', (t.tags || []).map(x => '#' + x).join(' '), t.note || '']);

const y12 = addMonths(month + '-01', -11).slice(0, 7), catAll = {};
tx.filter(t => t.date.slice(0, 7) >= y12 && t.date.slice(0, 7) <= month).forEach(t => { const k = `${T[t.type]}|${t.category || 'Outros'}`; catAll[k] = catAll[k] || [0, 0]; catAll[k][1] = r2(catAll[k][1] + t.amount); if (inM(t, month)) catAll[k][0] = r2(catAll[k][0] + t.amount); });
const porCat = Object.entries(catAll).sort((a, b) => b[1][1] - a[1][1]).map(([k, v]) => [k.split('|')[1], k.split('|')[0], v[0], v[1]]);

const abas = [
  { nome: 'Resumo', kv: true, cols: [{ h: 'Item', w: 300 }, { h: 'Valor', t: 'money', w: 220 }], rows: resumo },
  { nome: 'Lançamentos', cols: [{ h: 'Data', t: 'date', w: 95 }, { h: 'Tipo', w: 105 }, { h: 'Categoria', w: 140 }, { h: 'Descrição', w: 260 }, { h: 'Valor', t: 'money', w: 120 }, { h: 'Situação', w: 90 }, { h: 'Pagamento', w: 105 }, { h: 'Conta / cartão', w: 140 }, { h: 'Parcela', w: 70 }, { h: 'Tags', w: 130 }, { h: 'Observação', w: 240 }], rows: lanc },
  { nome: 'Mês a mês', cols: [{ h: 'Mês', w: 150 }, { h: 'Receitas', t: 'money', w: 130 }, { h: 'Despesas', t: 'money', w: 130 }, { h: 'Investido', t: 'money', w: 130 }, { h: 'Saldo', t: 'money', w: 130 }], rows: mesAMes },
  { nome: 'Por categoria', cols: [{ h: 'Categoria', w: 160 }, { h: 'Tipo', w: 110 }, { h: mLabel(month), t: 'money', w: 140 }, { h: 'Últimos 12 meses', t: 'money', w: 150 }], rows: porCat },
  { nome: 'Cartões', cols: [{ h: 'Cartão', w: 160 }, { h: 'Limite', t: 'money', w: 120 }, { h: 'Fecha dia', w: 90 }, { h: 'Vence dia', w: 90 }, { h: 'Pendente em faturas', t: 'money', w: 160 }],
    rows: cards.map(c => [c.name + (c === mainCard && cards.length > 1 ? ' ⭐' : ''), r2(c.limit), c.closing || '', c.due || '', r2(tx.filter(t => (cardOf(t) || {}).id === c.id && t.status === 'pending').reduce((a, t) => a + (t.type === 'income' ? -t.amount : t.amount), 0))]) },
  { nome: 'Metas', cols: [{ h: 'Meta', w: 200 }, { h: 'Alvo', t: 'money', w: 120 }, { h: 'Guardado', t: 'money', w: 120 }, { h: 'Falta', t: 'money', w: 120 }, { h: 'Progresso', t: 'pct', w: 100 }, { h: 'Prazo', t: 'date', w: 100 }],
    rows: goals.map(g => [g.name || '', r2(g.target), r2(g.current), r2(Math.max(0, (+g.target || 0) - (+g.current || 0))), g.target > 0 ? Math.min(1, (+g.current || 0) / g.target) : 0, g.deadline || '']) }
];

const body = { token: TOKEN, titulo: `Plann-C backup ${month} (${mLabel(month)})`, abas };
const r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' });
const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch { }
if (!j || !j.ok) { console.error('O script do Google não aceitou o backup:', r.status, (j && j.erro) || txt.slice(0, 300)); process.exit(1); }
if (!FORCE || lastDay) await logRef.set({ month, at: new Date().toISOString() }, { merge: true });
console.log(`Backup de ${mLabel(month)} salvo no Google Drive (${tx.length} lançamentos).`);
process.exit(0);
