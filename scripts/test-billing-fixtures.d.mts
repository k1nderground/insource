import type { Database } from '../backend/src/database/index.js';
interface Plan {
  id: string;
  versionId: string;
  versionInternalId: string;
  publicId: string;
}
export function testPlan(db: Database, limit?: number): Promise<Plan>;
export function testSubscription(db: Database, org: string, limit?: number): Promise<Plan>;
