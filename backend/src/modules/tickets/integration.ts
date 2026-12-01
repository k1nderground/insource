import type { PoolConnection } from 'mysql2/promise';
import { TicketRepository } from './repository.js';
/** Called inside the verified client connection transaction, in HTTP or Worker composition. */
export async function syncClientTicketVisibility(
  client: string,
  organization: string,
  tx: PoolConnection,
) {
  const repository = new TicketRepository();
  for (const ticket of await repository.waitingForClient(client, tx))
    await repository.grantVisibility(ticket, organization, tx);
}
