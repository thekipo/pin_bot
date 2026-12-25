// Callback buttons for the admin-only channel posting composer.
// Only the posting flow uses inline callback buttons; non-admin callers are
// rejected inside handlePostingCallback (forwarded previews/controls cannot be
// used to manage posts).

import { api } from 'sdk';
import { handlePostingCallback } from '../lib/postingFlow.js';

export default async function (query) {
  if (!query || typeof query !== 'object') return;
  try {
    await handlePostingCallback(query);
  } catch (error) {
    console.error('callback_query handler failed', error);
    try {
      await api.answerCallbackQuery({
        callback_query_id: query.id,
        text: 'Произошла ошибка. Попробуйте ещё раз.',
        show_alert: true,
      });
    } catch (answerError) {
      console.warn('Could not answer failed callback query', answerError?.description || answerError?.message);
    }
  }
}
