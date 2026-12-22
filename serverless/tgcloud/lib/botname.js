// Bot username lookup with a 1 hour cache and CONFIG.botUsername fallback.

import { api, cache } from 'sdk';
import { CONFIG } from './config.js';
import { apiError, describeError } from './errors.js';

const BOT_USERNAME_CACHE_KEY = 'bot-username';
const BOT_USERNAME_CACHE_TTL_SECONDS = 3600;

export async function getBotUsername() {
  try {
    const cached = await cache.get(BOT_USERNAME_CACHE_KEY);
    if (typeof cached === 'string' && cached.trim()) return cached.trim();
  } catch (error) {
    console.warn(`cache.get(${BOT_USERNAME_CACHE_KEY}) failed: ${describeError(error)}`);
  }

  let username = '';
  try {
    const me = await api.getMe();
    if (me && typeof me.username === 'string') username = me.username.trim();
  } catch (error) {
    console.warn(`api.getMe failed while resolving bot username: ${describeError(error)}`);
  }
  if (!username) username = typeof CONFIG.botUsername === 'string' ? CONFIG.botUsername.trim() : '';
  if (!username) throw apiError('Bot username is not available', 500);

  try {
    await cache.set(BOT_USERNAME_CACHE_KEY, username, { ttl: BOT_USERNAME_CACHE_TTL_SECONDS });
  } catch (error) {
    console.warn(`cache.set(${BOT_USERNAME_CACHE_KEY}) failed: ${describeError(error)}`);
  }
  return username;
}
