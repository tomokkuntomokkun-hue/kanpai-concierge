import { createLineWebhook } from '../lib/line-webhook.js';

// Preserve signed bytes and keep verification free of database/SDK cold starts.
export default { fetch: createLineWebhook() };
