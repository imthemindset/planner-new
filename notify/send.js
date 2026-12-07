// Plann-C: envia as notificações (roda de hora em hora no GitHub Actions).
// Precisa do segredo FIREBASE_SERVICE_ACCOUNT (JSON da conta de serviço do Firebase).
import admin from 'firebase-admin';

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
if (!sa.project_id) { console.log('Segredo FIREBASE_SERVICE_ACCOUNT não configurado. Nada a fazer.'); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore(), fcm = admin.messaging();
const FORCE = process.env.FORCE === '1'; // execução manual: manda tudo agora (para testar)
const APP_URL = process.env.APP_URL || 'https://imthemindset.github.io/planner-new/';

const brl = v => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
function nowIn(tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour % 24, wd };
}
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const br = d => d.slice(8, 10) + '/' + d.slice(5, 7);
const hourOf = (v, def) => { const h = parseInt(String(v ?? '').split(':')[0], 10); return isNaN(h) ? def : h; };

// Compras no cartão de crédito: em vez de cada compra, avisa a fatura (no dia do vencimento)
const pad2 = n => String(n).padStart(2, '0');
const clampN = (n, a, b) => Math.min(b, Math.max(a, n));
function addMonths(s, n) { const [y, m, d] = s.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)), dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(Math.min(d, dim))}`; }
function cardInvoices(tx, cards) {
  if (!cards || !cards.length) return tx;
  const main = cards.find(c => c.main) || cards[0], out = [], inv = new Map();
  for (const t of tx) {
    const c = t.accountId ? cards.find(x => x.id === t.accountId) : (t.payment === 'Crédito' && t.type === 'expense' ? main : null);
    if (!c || t.status !== 'pending' || t.type === 'investment') { out.push(t); continue; }
    const cl = clampN(+c.closing || 28, 1, 28), dd = clampN(+c.due || 5, 1, 28), d = String(t.date).slice(0, 10);
    let close = `${d.slice(0, 7)}-${pad2(cl)}`; if (d > close) close = addMonths(close, 1);
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(t.invClose || ''))) close = t.invClose;
    let due = `${close.slice(0, 7)}-${pad2(dd)}`; if (dd <= cl) due = addMonths(due, 1);
    const k = c.id + '|' + close, o = inv.get(k) || { type: 'expense', status: 'pending', date: due, description: `Fatura ${c.name}`, amount: 0 };
    o.amount += t.type === 'income' ? -(+t.amount || 0) : (+t.amount || 0); inv.set(k, o);
  }
  inv.forEach((o, k) => { const [cid, close] = k.split('|'), c = cards.find(x => x.id === cid), pp = ((c && c.prepay) || {})[close] || []; o.amount -= pp.reduce((a, x) => a + (+x.amount || 0), 0); if (o.amount > 0.009) out.push(o); });
  return out;
}
function billsMsg(tx, today, days) {
  const lim = addDays(today, days);
  const due = tx.filter(t => t.type !== 'income' && t.status === 'pending' && t.date <= lim).sort((a, b) => a.date.localeCompare(b.date));
  if (!due.length) return null;
  const late = due.filter(t => t.date < today), now = due.filter(t => t.date === today), next = due.filter(t => t.date > today);
  const sum = l => brl(l.reduce((a, t) => a + (+t.amount || 0), 0));
  const parts = [];
  if (now.length) parts.push(`Hoje: ${now.slice(0, 3).map(t => `${t.description} ${brl(t.amount)}`).join(', ')}${now.length > 3 ? ` e mais ${now.length - 3}` : ''}`);
  if (late.length) parts.push(`${late.length} atrasada${late.length > 1 ? 's' : ''} (${sum(late)})`);
  if (next.length) parts.push(`Até ${br(lim)}: ${next.length} conta${next.length > 1 ? 's' : ''} (${sum(next)})`);
  return { title: now.length ? `💸 ${now.length > 1 ? now.length + ' despesas vencem' : 'Despesa vence'} hoje` : late.length ? '⚠️ Contas atrasadas' : '🗓️ Contas a vencer', body: parts.join(' · '), tag: 'bills' };
}
function dayMsg(tx, today) {
  const l = tx.filter(t => t.date === today);
  if (!l.length) return { title: '✍️ Hora de lançar', body: 'Você ainda não registrou nada hoje. Toque para lançar pelo assistente.', tag: 'daily', url: APP_URL + '#ai' };
  const exp = l.filter(t => t.type === 'expense'), inc = l.filter(t => t.type === 'income');
  const s = a => a.reduce((x, t) => x + (+t.amount || 0), 0);
  const top = [...exp].sort((a, b) => b.amount - a.amount)[0];
  const bits = [`${l.length} lançamento${l.length > 1 ? 's' : ''}`];
  if (exp.length) bits.push(`gastos ${brl(s(exp))}`);
  if (inc.length) bits.push(`entradas ${brl(s(inc))}`);
  return { title: '📊 Seus lançamentos de hoje', body: bits.join(' · ') + (top ? ` · maior: ${top.description} (${brl(top.amount)})` : ''), tag: 'daily' };
}
function weekMsg(tx, today) {
  const from = addDays(today, -6), l = tx.filter(t => t.date >= from && t.date <= today);
  const s = ty => l.filter(t => t.type === ty).reduce((a, t) => a + (+t.amount || 0), 0);
  const cats = {}; l.filter(t => t.type === 'expense').forEach(t => cats[t.category] = (cats[t.category] || 0) + (+t.amount || 0));
  const top = Object.entries(cats).sort((a, b) => b[1] - a[1])[0];
  return { title: '🗓️ Resumo da semana', body: `Receitas ${brl(s('income'))} · Despesas ${brl(s('expense'))}${top ? ` · Maior categoria: ${top[0]}` : ''}`, tag: 'weekly' };
}

const settings = await db.collection('userSettings').get();
let sent = 0;
for (const doc of settings.docs) {
  const st = doc.data() || {}, uid = doc.id;
  const tokens = ((st.push && st.push.tokens) || []).map(x => x.t).filter(Boolean);
  if (!tokens.length) continue;
  const n = st.notif || {}, tz = (st.push && st.push.tz) || 'America/Sao_Paulo', now = nowIn(tz);
  const logRef = db.collection('pushLog').doc(uid), log = (await logRef.get()).data() || {};
  const due = [];
  if (n.bills && (FORCE || (log.bills !== now.date && now.hour >= hourOf(n.billsTime, 8)))) due.push('bills');
  if (n.daily && (FORCE || (log.daily !== now.date && now.hour >= hourOf(n.dailyTime, 20)))) due.push('daily');
  if (n.weekly && (FORCE || (log.weekly !== now.date && now.wd === (n.weeklyDay ?? 1) && now.hour >= hourOf(n.billsTime, 8)))) due.push('weekly');
  if (!due.length) continue;
  const tx = (await db.collection('transactions').where('userId', '==', uid).get()).docs.map(d => d.data());
  const msgs = [];
  for (const k of due) {
    const m = k === 'bills' ? billsMsg(cardInvoices(tx, st.cards), now.date, n.billsDays || 3) : k === 'daily' ? dayMsg(tx, now.date) : weekMsg(tx, now.date);
    if (m) msgs.push(m);
    log[k] = now.date;
  }
  const dead = new Set();
  for (const m of msgs) {
    const r = await fcm.sendEachForMulticast({ tokens, data: { title: m.title, body: m.body, tag: m.tag, url: m.url || APP_URL }, webpush: { headers: { Urgency: 'high', TTL: '43200' }, fcmOptions: { link: m.url || APP_URL } } });
    r.responses.forEach((x, i) => { if (x.success) sent++; else { const c = x.error && x.error.code; console.log('falha', c); if (/registration-token-not-registered|invalid-registration-token|invalid-argument/.test(c || '')) dead.add(tokens[i]); } });
  }
  if (!FORCE) await logRef.set(log, { merge: true });
  if (dead.size) await doc.ref.update({ 'push.tokens': (st.push.tokens || []).filter(x => !dead.has(x.t)) });
}
console.log(`Notificações enviadas: ${sent}`);
process.exit(0);
