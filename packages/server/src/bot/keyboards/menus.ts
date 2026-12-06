import { InlineKeyboard, Keyboard } from 'grammy';
import {
  DEFAULT_BOT_MENU_LABELS,
  type BotMenuLabelsMap,
} from '../../services/settings.service.js';
import { addStyledInlineButton, addStyledReplyButton } from './styled.js';

export const MENU_LABELS = DEFAULT_BOT_MENU_LABELS;

export const ADMIN_MENU_LABEL = '🛠 پنل مدیریت';

export function normalizePersianMenuText(text: string): string {
  return text.replace(/\u200c/g, '').trim();
}

const menuKeyboardCache = new Map<string, Keyboard>();

export interface MainMenuVisibilityOptions {
  trialEnabled?: boolean;
  referralEnabled?: boolean;
}

export function buildMainMenuKeyboard(
  emojiIds: Record<string, string> = {},
  isAdmin = false,
  labels: BotMenuLabelsMap = MENU_LABELS,
  visibility: MainMenuVisibilityOptions = {},
): Keyboard {
  const trialEnabled = visibility.trialEnabled !== false;
  const referralEnabled = visibility.referralEnabled !== false;
  const cacheKey = JSON.stringify([
    emojiIds.buy ?? '',
    emojiIds.renew ?? '',
    emojiIds.wallet ?? '',
    emojiIds.subscriptions ?? '',
    emojiIds.trial ?? '',
    emojiIds.guides ?? '',
    emojiIds.apps ?? '',
    emojiIds.support ?? '',
    emojiIds.cooperation ?? '',
    emojiIds.referral ?? '',
    labels.BUY,
    labels.RENEW,
    labels.WALLET,
    labels.MY_SUBS,
    labels.TRIAL,
    labels.GUIDE,
    labels.APPS,
    labels.SUPPORT,
    labels.COOPERATION,
    labels.REFERRAL,
    isAdmin ? '1' : '0',
    trialEnabled ? '1' : '0',
    referralEnabled ? '1' : '0',
  ]);
  const cached = menuKeyboardCache.get(cacheKey);
  if (cached) return cached;

  const kb = new Keyboard();

  addStyledReplyButton(kb, labels.BUY, 'success', emojiIds.buy);
  kb.row();

  addStyledReplyButton(kb, labels.RENEW, 'primary', emojiIds.renew);
  addStyledReplyButton(kb, labels.WALLET, 'primary', emojiIds.wallet);
  addStyledReplyButton(kb, labels.MY_SUBS, 'primary', emojiIds.subscriptions);
  kb.row();

  if (trialEnabled) {
    addStyledReplyButton(kb, labels.TRIAL, 'danger', emojiIds.trial);
  }
  addStyledReplyButton(kb, labels.GUIDE, 'danger', emojiIds.guides);
  addStyledReplyButton(kb, labels.APPS, 'danger', emojiIds.apps);
  kb.row();

  addStyledReplyButton(kb, labels.SUPPORT, undefined, emojiIds.support);
  addStyledReplyButton(kb, labels.COOPERATION, undefined, emojiIds.cooperation);
  if (referralEnabled) {
    addStyledReplyButton(kb, labels.REFERRAL, undefined, emojiIds.referral);
  }

  if (isAdmin) {
    kb.row();
    addStyledReplyButton(kb, ADMIN_MENU_LABEL, 'primary');
  }

  const built = kb.resized().persistent();
  if (menuKeyboardCache.size > 20) menuKeyboardCache.clear();
  menuKeyboardCache.set(cacheKey, built);
  return built;
}

export function buildOsSelectionKeyboard(prefix: 'apps' | 'guides'): InlineKeyboard {
  const kb = new InlineKeyboard();
  addStyledInlineButton(kb, 'Android', `${prefix}:os:android`, 'primary');
  addStyledInlineButton(kb, 'iOS', `${prefix}:os:ios`, 'primary');
  kb.row();
  addStyledInlineButton(kb, 'Windows', `${prefix}:os:windows`);
  addStyledInlineButton(kb, 'macOS', `${prefix}:os:macos`);
  addStyledInlineButton(kb, 'Linux', `${prefix}:os:linux`);
  kb.row();
  addStyledInlineButton(kb, '⬅️ بازگشت', 'nav:home');
  return kb;
}
