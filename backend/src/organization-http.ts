import { z } from 'zod';
export const orgParams = z.object({ org: z.uuid() });
export const itemParams = orgParams.extend({ id: z.string().regex(/^[1-9][0-9]*$/) });
