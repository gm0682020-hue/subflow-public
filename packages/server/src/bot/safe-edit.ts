import { GrammyError } from 'grammy';

export interface EditableMessageCtx {
  editMessageText: (text: string, extra?: any) => Promise<unknown>;
}

export async function safeEditMessageText(
  ctx: EditableMessageCtx,
  text: string,
  extra?: Record<string, unknown>,
): Promise<void> {
  try {
    await ctx.editMessageText(text, extra);
  } catch (err) {
    if (
      err instanceof GrammyError &&
      err.error_code === 400 &&
      err.description.toLowerCase().includes('message is not modified')
    ) {
      return;
    }
    throw err;
  }
}
