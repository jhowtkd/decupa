import { createLimitedQueue } from "@decupa/queue";

export const mediaWork = createLimitedQueue(1);
