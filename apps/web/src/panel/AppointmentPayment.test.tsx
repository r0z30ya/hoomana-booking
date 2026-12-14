import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AppointmentPayment } from './AppointmentPayment';

afterEach(() => vi.unstubAllGlobals());

const booking = { uid: 'booking-1', clientId: 'patient-1', patientName: 'بیمار نمونه', title: 'ویزیت', doctorName: 'دکتر نمونه' };
const account = { bookings: [{ uid: booking.uid, balance: '200000', cancelled: false }], movements: [] };

it('records a receipt against the selected appointment with method and description', async () => {
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.endsWith('/methods')) return Promise.resolve(Response.json({ methods: [{ id: 'CASH', title: 'نقد', active: true }, { id: 'OLD', title: 'غیرفعال', active: false }] }));
    if (path.includes('/patients/')) return Promise.resolve(Response.json(account));
    if (init?.method === 'POST') return Promise.resolve(Response.json({ id: 'receipt' }));
    throw Error('Unexpected request');
  });
  vi.stubGlobal('fetch', fetcher);
  const onSaved = vi.fn();
  render(<AppointmentPayment booking={booking} onClose={vi.fn()} onSaved={onSaved} />);
  await screen.findByText(/مانده نوبت/);
  expect(screen.queryByRole('option', { name: 'غیرفعال' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('مبلغ (تومان)'), { target: { value: '100000' } });
  fireEvent.change(screen.getByLabelText('شرح پرداخت'), { target: { value: 'بیعانه' } });
  fireEvent.click(screen.getByRole('button', { name: 'ثبت دریافت' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const posted = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/commands') && init?.method === 'POST')?.[1];
  expect(JSON.parse(String(posted?.body))).toMatchObject({ kind: 'receipt', patient: 'patient-1', booking: 'booking-1', amount: 100000, method: 'CASH', note: 'بیعانه' });
  expect((posted?.headers as Record<string, string>)['idempotency-key']).toBeTruthy();
});

it('retries an uncertain receipt with the original key and payload', async () => {
  let attempts = 0;
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.endsWith('/methods')) return Promise.resolve(Response.json({ methods: [{ id: 'CASH', title: 'نقد', active: true }] }));
    if (path.includes('/patients/')) return Promise.resolve(Response.json(account));
    if (init?.method === 'POST') { attempts++; return attempts === 1 ? Promise.reject(new Error('network')) : Promise.resolve(Response.json({ id: 'receipt' })); }
    throw Error('Unexpected request');
  });
  vi.stubGlobal('fetch', fetcher);
  const onSaved = vi.fn();
  render(<AppointmentPayment booking={booking} onClose={vi.fn()} onSaved={onSaved} />);
  await screen.findByText(/مانده نوبت/);
  fireEvent.change(screen.getByLabelText('مبلغ (تومان)'), { target: { value: '100000' } });
  fireEvent.click(screen.getByRole('button', { name: 'ثبت دریافت' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('نتیجه ثبت مشخص نشد');
  expect(screen.getByLabelText('مبلغ (تومان)')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'تلاش مجدد' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const calls = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/commands')).map(([, init]) => init);
  expect(calls).toHaveLength(2);
  expect(calls[0]?.body).toBe(calls[1]?.body);
  expect((calls[0]?.headers as Record<string, string>)['idempotency-key']).toBe((calls[1]?.headers as Record<string, string>)['idempotency-key']);
});

it('does not offer a receipt for a booking without a known price', async () => {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).endsWith('/methods') ? { methods: [{ id: 'CASH', title: 'نقد', active: true }] } : { bookings: [{ uid: booking.uid, balance: null, cancelled: false }], movements: [] }))));
  render(<AppointmentPayment booking={booking} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(await screen.findByText(/قیمت این نوبت مشخص نیست/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'ثبت دریافت' })).not.toBeInTheDocument();
});
