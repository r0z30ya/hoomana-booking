import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Calendar, noon, shift, today } from './AppointmentsPage';
import './finance.css';

type Method = { id: string; title: string; active: boolean };
type Client = { id: string; firstName: string; lastName: string };
type Doctor = { id: string; name: string };
type Account = { bookings: { uid: string; title: string | null; balance: string | null; performed: string | null; cancelled: boolean }[]; movements: { id: string; kind: string; amount: number; booking: string | null }[]; credits: { id: string; amount: number; available: string }[] };
type Report = { cash: { method: string | null; net: string; receipts: string; expenses: string; refunds: string }[]; work: { doctor: string | null; title: string | null; count: string; value: string | null; unknown: string }[] };
type Operation = 'receipt' | 'allocate' | 'refund' | 'expense' | 'perform' | 'method' | 'method-status';
const labels: Record<Operation, string> = { receipt: 'دریافت وجه', allocate: 'تخصیص اعتبار', refund: 'استرداد وجه', expense: 'ثبت هزینه', perform: 'انجام خدمت', method: 'روش پرداخت جدید', 'method-status': 'وضعیت روش پرداخت' };
const dateLabel = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', day: 'numeric', month: 'long', year: 'numeric' });
const fmt = (value: string | number | null) => value === null ? 'نامشخص' : BigInt(value).toLocaleString('fa-IR');
async function get<T>(path: string): Promise<T> { const response = await fetch(path); if (!response.ok) throw Error(); return response.json() as Promise<T>; }

export function FinancePage() {
  const [methods, setMethods] = useState<Method[]>([]), [owner, setOwner] = useState(false), [clients, setClients] = useState<Client[]>([]), [doctors, setDoctors] = useState<Doctor[]>([]);
  const [search, setSearch] = useState(''), [patient, setPatient] = useState(''), [account, setAccount] = useState<Account | null>(null), [report, setReport] = useState<Report | null>(null);
  const [kind, setKind] = useState<Operation>('receipt'), [message, setMessage] = useState(''), [error, setError] = useState(''), [version, setVersion] = useState(0), [busy, setBusy] = useState(false), [reportBusy, setReportBusy] = useState(false);
  const [from, setFrom] = useState(today), [to, setTo] = useState(today), [activeDate, setActiveDate] = useState<'from' | 'to'>('from');
  const [reportRange, setReportRange] = useState<{ from: string; to: string } | null>(null);
  const retry = useRef<{ signature: string; key: string; body: string } | null>(null);
  useEffect(() => { let live = true; void get<{ owner: boolean; methods: Method[] }>('/tenant/finance/methods').then(x => { if (live) { setOwner(x.owner); setMethods(x.methods); } }).catch(() => { if (live) setError('دریافت روش‌های پرداخت انجام نشد.'); }); return () => { live = false; }; }, [version]);
  useEffect(() => { let live = true; const timer = window.setTimeout(() => { void get<{ clients: Client[] }>('/tenant/clients?q=' + encodeURIComponent(search)).then(x => { if (live) setClients(x.clients); }).catch(() => { if (live) setError('دریافت فهرست مراجعین انجام نشد.'); }); }, 200); return () => { live = false; window.clearTimeout(timer); }; }, [search]);
  useEffect(() => { let live = true; setAccount(null); if (patient) void get<Account>('/tenant/finance/patients/' + patient).then(x => { if (live) setAccount(x); }).catch(() => { if (live) setError('دریافت حساب مراجعه‌کننده انجام نشد.'); }); return () => { live = false; }; }, [patient, version]);
  useEffect(() => { let live = true; void get<{ doctors: Doctor[] }>('/tenant/scheduling/doctors').then(x => { if (live) setDoctors(x.doctors); }).catch(() => {}); return () => { live = false; }; }, []);
  const currentPatient = clients.find(client => client.id === patient);
  const availableCredit = account?.credits.reduce((total, credit) => total + BigInt(credit.available), 0n).toString();
  const total = report?.cash.find(item => item.method === null);
  const needsPatient = ['receipt', 'allocate', 'refund', 'perform'].includes(kind);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const form = event.currentTarget, fields = new FormData(form), value = (key: string) => String(fields.get(key) ?? ''), command: Record<string, unknown> = { kind };
    if (kind === 'receipt') Object.assign(command, { patient, booking: value('booking') || null });
    if (kind === 'perform' || kind === 'allocate') command.booking = value('booking');
    if (kind === 'refund' || kind === 'allocate') command.receipt = value('receipt');
    if (kind === 'expense') command.category = value('category');
    if (kind === 'allocate') command.amount = Number(value('amount'));
    if (['receipt', 'expense', 'refund'].includes(kind)) Object.assign(command, { amount: Number(value('amount')), method: value('method'), note: value('note') });
    if (kind === 'method') Object.assign(command, { title: value('title'), type: value('type') });
    if (kind === 'method-status') Object.assign(command, { method: value('method'), active: value('active') === 'yes' });
    const signature = JSON.stringify(command);
    if (retry.current?.signature !== signature) retry.current = { signature, key: crypto.randomUUID(), body: JSON.stringify({ ...command, at: new Date().toISOString() }) };
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/tenant/finance/commands', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': retry.current.key }, body: retry.current.body });
      if (!response.ok) throw Error();
      retry.current = null; form.reset(); setReport(null); setReportRange(null); setVersion(n => n + 1); setMessage('عملیات با موفقیت ثبت شد.');
    } catch { setError('ثبت تأیید نشد. اطلاعات را بررسی کنید؛ برای تلاش مجدد، فرم را بدون تغییر ارسال کنید.'); }
    finally { setBusy(false); }
  }
  async function loadReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError('');
    if (from > to) { setError('تاریخ شروع باید قبل از تاریخ پایان یا برابر با آن باشد.'); return; }
    setReportBusy(true);
    try { const result = await get<Report>('/tenant/finance/report?' + new URLSearchParams({ from, until: shift(to, 1) })); setReport(result); setReportRange({ from, to }); }
    catch { setReport(null); setReportRange(null); setError('دریافت گزارش انجام نشد. دوباره تلاش کنید.'); }
    finally { setReportBusy(false); }
  }
  const selectDate = (date: string) => { if (activeDate === 'from') { setFrom(date); if (date > to) setTo(date); setActiveDate('to'); } else { setTo(date); if (date < from) setFrom(date); } };
  const dateText = (date: string) => dateLabel.format(noon(date));
  return <section className="finance" dir="rtl">
    <header className="finance-heading"><div><span className="finance-eyebrow">مدیریت مالی مجموعه</span><h1 className="pnl-page-title">حسابداری</h1><p>دریافت‌ها، هزینه‌ها و حساب مراجعین را یک‌جا مدیریت کنید.</p></div><div className="finance-heading-icon" aria-hidden="true">◫</div></header>
    {message && <p className="finance-alert success" role="status">{message}</p>}{error && <p className="finance-alert error" role="alert">{error}</p>}
    <div className="finance-layout"><div className="finance-main">
      <section className="finance-card finance-patient"><div className="finance-section-head"><div><span className="finance-kicker">پرونده مالی</span><h2>انتخاب مراجعه‌کننده</h2><p>برای مشاهده حساب یا ثبت دریافت، ابتدا مراجعه‌کننده را انتخاب کنید.</p></div><span className="finance-icon" aria-hidden="true">♙</span></div>
        <div className="finance-fields finance-patient-fields"><label>جستجوی مراجعه‌کننده<input value={search} onChange={e => setSearch(e.target.value)} placeholder="نام یا شماره تماس" /></label><label>پرونده مراجعه‌کننده<select value={patient} onChange={e => { setAccount(null); setPatient(e.target.value); }}><option value="">انتخاب مراجعه‌کننده</option>{clients.map(x => <option key={x.id} value={x.id}>{x.firstName} {x.lastName}</option>)}</select></label></div>
        {account ? <div className="finance-account"><div className="finance-account-top"><div><strong>حساب {currentPatient ? `${currentPatient.firstName} ${currentPatient.lastName}` : 'مراجعه‌کننده'}</strong><small>اعتبار تخصیص‌نیافته</small></div><b>{fmt(availableCredit ?? '0')} <small>تومان</small></b></div>{account.bookings.length > 0 && <div className="finance-rows">{account.bookings.map(b => <div className="finance-row" key={b.uid}><span><strong>{b.title ?? 'نوبت'}</strong><small>{b.cancelled ? 'لغوشده' : b.performed ? 'انجام‌شده' : 'انجام‌نشده'}</small></span><span>مانده: <b>{fmt(b.balance)}</b> تومان</span></div>)}</div>}{account.movements.length > 0 && <details className="finance-history"><summary>مشاهده گردش حساب ({fmt(account.movements.length)})</summary>{account.movements.map(m => <div className="finance-row" key={m.kind + m.id}><span>{m.kind === 'receipt' ? 'دریافت وجه' : 'استرداد وجه'}<small>{m.booking ? 'مرتبط با نوبت' : 'بدون انتساب به نوبت'}</small></span><b>{fmt(m.amount)} تومان</b></div>)}</details>}</div> : <div className="finance-hint"><span>ⓘ</span> با انتخاب مراجعه‌کننده، مانده و گردش حساب او اینجا نمایش داده می‌شود.</div>}
      </section>
      <section className="finance-card"><div className="finance-section-head"><div><span className="finance-kicker">عملیات صندوق</span><h2>ثبت عملیات مالی</h2><p>نوع عملیات را انتخاب و اطلاعات مورد نیاز را وارد کنید.</p></div><span className="finance-icon" aria-hidden="true">＋</span></div>
        <div className="finance-operation-tabs" role="group" aria-label="نوع عملیات مالی">{(['receipt', 'allocate', 'refund', 'expense', 'perform'] as Operation[]).map(item => <button key={item} type="button" aria-pressed={kind === item} onClick={() => { setKind(item); setError(''); }}>{labels[item]}</button>)}{owner && (['method', 'method-status'] as Operation[]).map(item => <button key={item} type="button" aria-pressed={kind === item} onClick={() => { setKind(item); setError(''); }}>{labels[item]}</button>)}</div>
        <form key={kind + patient} onSubmit={submit}><fieldset disabled={busy} className="finance-fieldset"><div className="finance-fields">
          {['receipt', 'perform', 'allocate'].includes(kind) && <label>نوبت<select name="booking" required={kind !== 'receipt'}><option value="">{kind === 'receipt' ? 'بدون انتساب به نوبت' : 'انتخاب نوبت'}</option>{account?.bookings.filter(b => !b.cancelled && (kind !== 'perform' || !b.performed)).map(b => <option key={b.uid} value={b.uid}>{b.title ?? 'نوبت'} · {b.uid}</option>)}</select></label>}
          {kind === 'allocate' && <label>دریافت دارای اعتبار<select name="receipt" required defaultValue=""><option value="">انتخاب دریافت</option>{account?.credits.filter(c => BigInt(c.available) > 0n).map(c => <option key={c.id} value={c.id}>{fmt(c.available)} تومان · {c.id}</option>)}</select></label>}
          {kind === 'refund' && <label>دریافت اولیه<select name="receipt" required defaultValue=""><option value="">انتخاب دریافت</option>{account?.movements.filter(m => m.kind === 'receipt').map(m => <option key={m.id} value={m.id}>{fmt(m.amount)} تومان · {m.id}</option>)}</select></label>}
          {kind === 'expense' && <label>دسته هزینه<input name="category" placeholder="مثلاً اجاره یا تجهیزات" required /></label>}
          {['receipt', 'refund', 'expense', 'allocate'].includes(kind) && <label>مبلغ <span className="finance-input-wrap"><input type="number" min="1" max="2000000000" name="amount" placeholder="۰" required /><span>تومان</span></span></label>}
          {['receipt', 'refund', 'expense'].includes(kind) && <label>توضیحات<input name="note" maxLength={500} placeholder="توضیحی برای این عملیات" required={kind !== 'receipt'} /></label>}
          {!['perform', 'method', 'allocate'].includes(kind) && <label>روش پرداخت<select required name="method">{methods.filter(m => kind === 'method-status' || m.active).map(m => <option key={m.id} value={m.id}>{m.title}</option>)}</select></label>}
          {kind === 'method' && <><label>نام روش پرداخت<input name="title" maxLength={120} placeholder="نام روش" required /></label><label>نوع روش<select name="type"><option value="CARD">کارت</option><option value="TRANSFER">انتقال</option><option value="CASH">نقد</option><option value="OTHER">سایر</option></select></label></>}
          {kind === 'method-status' && <label>وضعیت<select name="active"><option value="yes">فعال</option><option value="no">غیرفعال</option></select></label>}
        </div><div className="finance-form-footer"><span>{needsPatient && !patient ? 'ابتدا مراجعه‌کننده را انتخاب کنید.' : 'مبالغ بر حسب تومان ثبت می‌شوند.'}</span><button className="finance-primary" disabled={needsPatient && !patient}>{busy ? 'در حال ثبت…' : labels[kind]}</button></div></fieldset></form>
      </section>
      <section className="finance-card finance-report"><div className="finance-section-head"><div><span className="finance-kicker">نمای کلی</span><h2>گزارش مجموعه و پزشکان</h2><p>بازه موردنظر را از تقویم انتخاب و گزارش را مشاهده کنید.</p></div><span className="finance-icon" aria-hidden="true">⌁</span></div>
        <form onSubmit={loadReport}><div className="finance-range"><button type="button" className="finance-date" aria-pressed={activeDate === 'from'} onClick={() => setActiveDate('from')}><small>از تاریخ</small><strong>{dateText(from)}</strong><span>▦</span></button><span className="finance-range-arrow" aria-hidden="true">←</span><button type="button" className="finance-date" aria-pressed={activeDate === 'to'} onClick={() => setActiveDate('to')}><small>تا تاریخ</small><strong>{dateText(to)}</strong><span>▦</span></button><button className="finance-primary finance-report-button" disabled={reportBusy}>{reportBusy ? 'در حال دریافت…' : 'نمایش گزارش'}</button></div></form>
        <div className="finance-summary">{[{ label: 'دریافت‌ها', value: total?.receipts, icon: '↙', type: 'income' }, { label: 'استرداد', value: total?.refunds, icon: '↗', type: 'refund' }, { label: 'هزینه‌ها', value: total?.expenses, icon: '−', type: 'expense' }, { label: 'خالص صندوق', value: total?.net, icon: '◫', type: 'net' }].map(item => <div key={item.label} className="finance-summary-item"><span className={'finance-stat-icon ' + item.type}>{item.icon}</span><small>{item.label}</small><strong>{item.value === undefined ? '—' : fmt(item.value)} <i>تومان</i></strong></div>)}</div>
        {report ? <div className="finance-report-results"><div className="finance-result-title"><strong>جزئیات گزارش</strong><span>{reportRange && `${dateText(reportRange.from)} تا ${dateText(reportRange.to)}`}</span></div>{report.cash.filter(x => x.method !== null).map(x => <div className="finance-row" key={x.method}><span>{methods.find(m => m.id === x.method)?.title ?? x.method}<small>دریافت {fmt(x.receipts)} · استرداد {fmt(x.refunds)} · هزینه {fmt(x.expenses)}</small></span><b>{fmt(x.net)} تومان</b></div>)}{report.work.filter(x => x.doctor !== null).map((x, i) => <div className="finance-row" key={i}><span>{doctors.find(d => d.id === x.doctor)?.name ?? 'پزشک'} · {x.title ?? 'خدمت'}<small>{fmt(x.count)} خدمت · {fmt(x.unknown)} مورد بدون قیمت</small></span><b>{fmt(x.value)} تومان</b></div>)}{report.cash.length <= 1 && report.work.length <= 1 && <p className="finance-empty">گردشی در این بازه ثبت نشده است.</p>}</div> : <div className="finance-empty">برای مشاهده جزئیات، بازه زمانی را انتخاب و گزارش را نمایش دهید.</div>}
      </section>
    </div><aside className="finance-card finance-calendar"><div className="finance-calendar-title"><div><span className="finance-kicker">بازه گزارش</span><h2>تقویم شمسی</h2></div><button type="button" onClick={() => { const date = today(); setFrom(date); setTo(date); setActiveDate('from'); }}>امروز</button></div><p>ابتدا تاریخ شروع و سپس تاریخ پایان گزارش را انتخاب کنید.</p><div className="finance-calendar-prompt">در حال انتخاب: <strong>{activeDate === 'from' ? 'تاریخ شروع' : 'تاریخ پایان'}</strong></div><Calendar date={activeDate === 'from' ? from : to} onSelect={selectDate} /><div className="finance-calendar-foot"><span>بازه انتخاب‌شده</span><strong>{dateText(from)}</strong><small>تا {dateText(to)}</small></div></aside></div>
  </section>;
}
