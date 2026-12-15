import { totalmem } from 'node:os';

// Finished conversations keep their pages open for review, so how many may stay live
// follows what the computer can hold rather than one number for every machine.
export const livePageBudget = (memoryBytes = totalmem()) => Math.min(192, Math.max(32, Math.round(memoryBytes / 2 ** 30) * 3));
