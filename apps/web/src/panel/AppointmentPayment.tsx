import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react';

export interface PaymentBooking {
  readonly uid: string;
  readonly clientId: string;
  readonly patientName: string;
  readonly title: string;
  readonly doctorName: string;
}

type Method = { id: string; title: string; active: boolean };
type Account = {
  bookings: { uid: string; balance: string | null; cancelled: boolean }[];
  movements: { id: string; booking: string | null; kind: string; amount: number; method: string; note: string | null }[];
};

export function AppointmentPayment({ booking, onClose, onSaved }: { readonly booking: PaymentBooking; readonly onClose: () => void; readonly onSaved: () => void }): JSX.Element {
  const [methods, setMethods] = useState<Method[]>([]);
  const [account, setAccount] = useState<Account | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; body: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, []);

  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const [methodsResponse, accountResponse] = await Promise.all([
          fetch('/tenant/finance/methods', { credentials: 'same-origin' }),
          fetch(`/tenant/finance/patients/${encodeURIComponent(booking.clientId)}`, { credentials: 'same-origin' }),
        ]);
        if (!methodsResponse.ok || !accountResponse.ok) throw new Error();
        const methodData = await methodsResponse.json() as { methods: Method[] };
        const accountData = await accountResponse.json() as Account;
        if (!live) return;
        const active = methodData.methods.filter(item => item.active);
        setMethods(methodData.methods); setMethod(active[0]?.id ?? ''); setAccount(accountData); setLoading(false);
      } catch { if (live) { setError('دریافت اطلاعات مالی انجام نشد. فرم را ببندید و دوباره تلاش کنید.'); setLoading(false); } }
    }
    void load();
    return () => { live = false; };
  }, [booking.clientId]);

  const financialBooking = account?.bookings.find(item => item.uid === booking.uid);
  const balance = financialBooking?.balance == null ? null : Number(financialBooking.balance);
  const receipts = account?.movements.filter(item => item.booking === booking.uid && item.kind === 'receipt') ?? [];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !financialBooking || financialBooking.cancelled || balance === null) return;
    const value = Number(amount);
    if (!Number.isInteger(value) || value < 1 || value > Math.min(balance, 2_000_000_000) || !method) {
      setError('مبلغ باید بیشتر از صفر و حداکثر برابر با مانده نوبت باشد.'); return;
    }
    if (!attempt.current) attempt.current = {
      key: crypto.randomUUID(),
      body: JSON.stringify({ kind: 'receipt', patient: booking.clientId, booking: booking.uid, amount: value, method, note, at: new Date().toISOString() }),
    };
    setBusy(true); setError('');
    try {
      const response = await fetch('/tenant/finance/commands', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'idempotency-key': attempt.current.key }, body: attempt.current.body });
      if (!response.ok) {
        if (response.status >= 500) throw new Error('uncertain');
        attempt.current = null; setUncertain(false);
        setError(response.status === 409 ? 'ثبت انجام نشد؛ مانده نوبت یا روش پرداخت تغییر کرده است. فرم را ببندید و دوباره باز کنید.' : 'ثبت انجام نشد؛ مبلغ و روش پرداخت را بررسی کنید.');
        return;
      }
      attempt.current = null; setUncertain(false); onSaved();
    } catch {
      setUncertain(true);
      setError('نتیجه ثبت مشخص نشد. برای جلوگیری از ثبت تکراری، همین درخواست را دوباره ارسال کنید.');
    } finally { setBusy(false); }
  }

  return <section className="appointments-create appointment-payment" aria-labelledby="appointment-payment-title">
    <div className="appointments-section-head"><div><span className="appointments-kicker">دریافت وجه نوبت</span><h2 id="appointment-payment-title" ref={heading} tabIndex={-1}>ثبت پرداخت {booking.patientName}</h2><p>{booking.title} · {booking.doctorName}</p></div><button type="button" className="appointments-close" aria-label="بستن فرم پرداخت" disabled={busy || uncertain} onClick={onClose}>×</button></div>
    {loading ? <p className="appointments-muted">در حال دریافت اطلاعات مالی…</p> : <>
      {error && <p className="appointments-field-error" role="alert">{error}</p>}
      {account && !financialBooking && <p className="appointments-field-error">اطلاعات مالی این نوبت در دسترس نیست.</p>}
      {financialBooking && balance === null && <p className="appointments-field-error">قیمت این نوبت مشخص نیست؛ ثبت دریافت مرتبط با آن ممکن نیست.</p>}
      {financialBooking?.cancelled && <p className="appointments-field-error">این نوبت لغو شده است.</p>}
      {balance !== null && <p className="appointments-muted">مانده نوبت: <strong>{balance.toLocaleString('fa-IR')} تومان</strong></p>}
      {receipts.length > 0 && <div className="appointment-payment-history"><strong>دریافت‌های مستقیم نوبت</strong><ul>{receipts.map(receipt => <li key={receipt.id}>{receipt.amount.toLocaleString('fa-IR')} تومان · {methods.find(item => item.id === receipt.method)?.title ?? receipt.method}{receipt.note ? ` · ${receipt.note}` : ''}</li>)}</ul></div>}
      {financialBooking && balance !== null && balance > 0 && !method && <p className="appointments-field-error">روش پرداخت فعالی وجود ندارد؛ ابتدا یک روش پرداخت فعال کنید.</p>}
      {financialBooking && !financialBooking.cancelled && balance !== null && balance > 0 && <form onSubmit={event => void submit(event)}><fieldset disabled={busy || uncertain} className="appointment-payment-fields"><label>مبلغ (تومان)<input type="number" min="1" max={Math.min(balance, 2_000_000_000)} step="1" required value={amount} onChange={event => setAmount(event.target.value)} /></label><label>روش پرداخت<select required value={method} onChange={event => setMethod(event.target.value)}><option value="">انتخاب روش پرداخت</option>{methods.filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label><label>شرح پرداخت<input maxLength={500} value={note} onChange={event => setNote(event.target.value)} placeholder="توضیح پرداخت (اختیاری)" /></label></fieldset><div className="appointment-payment-actions"><button type="button" className="appt-secondary" disabled={busy || uncertain} onClick={onClose}>انصراف</button><button type="submit" className="appointments-primary" disabled={busy || !method}>{busy ? 'در حال ثبت…' : uncertain ? 'تلاش مجدد' : 'ثبت دریافت'}</button></div></form>}
      {financialBooking && balance === 0 && <p className="appointments-muted">مانده این نوبت تسویه شده است.</p>}
    </>}
  </section>;
}
