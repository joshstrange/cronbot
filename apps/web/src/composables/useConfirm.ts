import { reactive } from 'vue';

/** What ConfirmDialog shows, and who is waiting for the answer. */
export interface ConfirmState {
  open: boolean;
  title: string;
  message: string;
  /** The confirming button's label: the action itself ("Delete", "Revoke"), never "OK". */
  ok: string;
  /** A destructive action: the button is danger, not accent. */
  danger: boolean;
  resolve: ((yes: boolean) => void) | null;
}

/**
 * One confirm per page: `confirm()` opens ConfirmDialog (bound to `state`) and resolves with the
 * answer, which the dialog reports through `answer`. Closing it any other way is a no.
 */
export function useConfirm() {
  const state = reactive<ConfirmState>({
    open: false,
    title: '',
    message: '',
    ok: '',
    danger: false,
    resolve: null,
  });

  function confirm(c: {
    title: string;
    message: string;
    ok: string;
    danger?: boolean;
  }): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      Object.assign(state, { open: true, danger: false, ...c, resolve });
    });
  }

  function answer(yes: boolean): void {
    const resolve = state.resolve;
    state.resolve = null;
    state.open = false;
    resolve?.(yes);
  }

  return { state, confirm, answer };
}
