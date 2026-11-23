import type { TenantTx } from '@hmn/db';

export interface IntroducedBooking { tenantId: string; uid: string; patient: string; doctor: string; service: string; title: string }
/** Called in the SAME transaction as creation of the local patient-booking link. */
export async function introduceBooking(tx: TenantTx, b: IntroducedBooking) {
  await tx.$executeRaw`INSERT INTO finance_bookings("tenantId",uid,patient,doctor,service,title,catalog,price,deposit)
    SELECT ${b.tenantId}::uuid,${b.uid},${b.patient}::uuid,${b.doctor}::uuid,${b.service},${b.title},c.id,c."totalTomans",c."depositTomans"
    FROM (SELECT 1) AS seed LEFT JOIN doctor_service_assignments a ON a."tenantId"=${b.tenantId}::uuid AND a."doctorId"=${b.doctor}::uuid AND a."engineServiceId"=${b.service}
    LEFT JOIN clinic_services c ON c."tenantId"=a."tenantId" AND c.id=a."clinicServiceId"`;
}
export async function cancelBooking(tx: TenantTx, tenantId: string, uid: string) {
  await tx.$executeRaw`UPDATE finance_bookings SET cancelled=true WHERE "tenantId"=${tenantId}::uuid AND uid=${uid}`;
}
