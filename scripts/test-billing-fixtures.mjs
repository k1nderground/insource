import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
/** Synthetic conditions only. No route, CLI or application runtime imports this helper. */
export async function testPlan(db, limit = 10000) {
  const [[database]] = await db.pool.query('SELECT DATABASE() name');
  assert.ok(
    database.name.endsWith('_test'),
    'Synthetic tariffs require a dedicated *_test database',
  );
  const publicId = randomUUID(),
    versionId = randomUUID();
  const [t] = await db.pool.execute(
    "INSERT INTO tariffs(public_id,code,status) VALUES(?,?,'PUBLISHED')",
    [publicId, 'fixture-' + randomUUID()],
  );
  const [v] = await db.pool.execute(
    "INSERT INTO tariff_versions(public_id,tariff_id,version_number,name,billing_period,price,employee_limit,features,support_level,effective_from) VALUES(?,?,1,'Synthetic isolated regression plan','MONTH',123.45,?,?,'BUSINESS_HOURS',UTC_TIMESTAMP(3))",
    [
      versionId,
      t.insertId,
      limit,
      JSON.stringify({ tickets: true, chat: true, attachments: true }),
    ],
  );
  await db.pool.execute('UPDATE tariffs SET current_version_id=? WHERE id=?', [
    v.insertId,
    t.insertId,
  ]);
  return { id: String(t.insertId), versionId, versionInternalId: String(v.insertId), publicId };
}
export async function testSubscription(db, org, limit = 10000) {
  const plan = await testPlan(db, limit);
  await db.pool.execute(
    "INSERT INTO subscriptions(public_id,organization_id,tariff_id,tariff_version_id,status,starts_at,ends_at) VALUES(?,?,?,?,'ACTIVE',UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 MONTH))",
    [randomUUID(), org, plan.id, plan.versionInternalId],
  );
  return plan;
}
