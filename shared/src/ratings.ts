import { z } from 'zod';
export const ratingInputSchema = z.object({ score: z.number().int().min(1).max(5) }).strict();
export interface ClientRating {
  average: number | null;
  count?: number;
  distribution?: { stars: number; count: number }[];
}
export interface TicketRating {
  rating: ClientRating;
  ownScore: number | null;
  canRate: boolean;
}
