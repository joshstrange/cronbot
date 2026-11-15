import { CronbotClient } from '@cronbot/client';

/** Cookie mode: same-origin requests with the session cookie and `X-Cronbot-UI`, no token. */
export const api = new CronbotClient({ baseUrl: '' });
