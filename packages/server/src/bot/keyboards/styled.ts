import { InlineKeyboard, Keyboard } from 'grammy';

export type ButtonStyle = 'success' | 'primary' | 'danger';

export function addStyledReplyButton(
  kb: Keyboard,
  text: string,
  style?: ButtonStyle,
  emojiId?: string,
): Keyboard {
  kb.text(text);
  if (style) {
    kb.style(style);
  }
  if (emojiId && emojiId.trim().length > 0) {
    kb.icon(emojiId.trim());
  }
  return kb;
}

export function addStyledInlineButton(
  kb: InlineKeyboard,
  text: string,
  callbackData: string,
  style?: ButtonStyle,
  emojiId?: string,
): InlineKeyboard {
  kb.text(text, callbackData);
  if (style) {
    kb.style(style);
  }
  if (emojiId && emojiId.trim().length > 0) {
    kb.icon(emojiId.trim());
  }
  return kb;
}
