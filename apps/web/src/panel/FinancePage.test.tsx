import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FinancePage } from './FinancePage';
import { noon, shift, today } from './AppointmentsPage';

afterEach(() => vi.unstubAllGlobals());
const client = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', firstName: 'بیمار', lastName: 'نمونه' };
const account = { bookings: [{ uid: 'booking', title: 'ویزیت', balance: '50000', performed: null, cancelled: false }], movements: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', kind: 'receipt', amount: 100000, booking: null }], credits: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', amount: 100000, available: '100000' }] };
function setup() {
 const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input);
  if (path.includes('/finance/methods')) return Promise.resolve(Response.json({ owner: true, methods: [{ id: 'CASH', title: 'نقد', active: true }] }));
  if (path.includes('/scheduling/doctors')) return Promise.resolve(Response.json({ doctors: [] }));
  if (path.includes('/tenant/clients?')) return Promise.resolve(Response.json({ clients: [client] }));
  if (path.includes('/finance/patients/')) return Promise.resolve(Response.json(account));
  if (path.includes('/finance/report?')) return Promise.resolve(Response.json({ cash: [{ method: null, receipts: '150000', refunds: '0', expenses: '0', net: '150000' }], work: [] }));
  if (path.includes('/finance/commands') && init?.method === 'POST') return Promise.resolve(Response.json({}));
  return Promise.resolve(new Response(null, { status: 404 }));
 });
 vi.stubGlobal('fetch', fetcher);
 render(<FinancePage />);
 return fetcher;
}

it('uses the shared solar calendar and includes the final day in the report request', async () => {
 const fetcher = setup();
 const calendar = screen.getByLabelText('تقویم شمسی');
 const first = today(), last = shift(first, 1);
 const label = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
 fireEvent.click(within(calendar).getByRole('button', { name: label.format(noon(first)) }));
 // Month boundaries can move the displayed calendar when the second date is selected.
 const tomorrow = within(calendar).queryByRole('button', { name: label.format(noon(last)) });
 if (!tomorrow) fireEvent.click(within(calendar).getByRole('button', { name: 'ماه بعد' }));
 fireEvent.click(within(calendar).getByRole('button', { name: label.format(noon(last)) }));
 fireEvent.click(screen.getByRole('button', { name: 'نمایش گزارش' }));
 await waitFor(() => expect(fetcher.mock.calls.some(([input]) => String(input).includes(`/tenant/finance/report?from=${first}&until=${shift(last, 1)}`))).toBe(true));
 expect(await screen.findAllByText(/۱۵۰٬۰۰۰/)).not.toHaveLength(0);
});

it('lets a selected patient allocate previously received credit', async () => {
 const fetcher = setup();
 const select = await screen.findByLabelText('پرونده مراجعه‌کننده');
 await screen.findByRole('option', { name: 'بیمار نمونه' });
 fireEvent.change(select, { target: { value: client.id } });
 await screen.findByText(/اعتبار تخصیص‌نیافته/);
 fireEvent.click(screen.getByRole('button', { name: 'تخصیص اعتبار' }));
 fireEvent.change(screen.getByLabelText('نوبت'), { target: { value: 'booking' } });
 fireEvent.change(screen.getByLabelText('دریافت دارای اعتبار'), { target: { value: account.credits[0]!.id } });
 fireEvent.change(screen.getByLabelText(/مبلغ/), { target: { value: '50000' } });
 fireEvent.click(screen.getAllByRole('button', { name: 'تخصیص اعتبار' })[1]!);
 await waitFor(() => expect(fetcher.mock.calls.some(([input, init]) => String(input).includes('/finance/commands') && JSON.parse(String(init?.body)).kind === 'allocate' && JSON.parse(String(init?.body)).amount === 50000)).toBe(true));
 expect(await screen.findByText('عملیات با موفقیت ثبت شد.')).toBeInTheDocument();
});
