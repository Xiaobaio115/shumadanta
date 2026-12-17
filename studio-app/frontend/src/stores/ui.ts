import { defineStore } from "pinia";
import { customRef, ref } from "vue";
export interface DialogChoice {
  id: string;
  label: string;
  primary?: boolean;
}
export const useUi = defineStore("ui", () => {
  const notice = ref("");
  let errorTicket = Symbol("ui-error");
  // Every assignment is a new notification, including identical text. Existing
  // callers can still assign ui.error directly or dismiss it with an empty string.
  const error = customRef<string>((track, trigger) => {
    let message = "";
    return {
      get() { track(); return message; },
      set(value) { message = value; errorTicket = Symbol("ui-error"); trigger(); },
    };
  });
  const dialog = ref<{
    title: string;
    message: string;
    choices: DialogChoice[];
  } | null>(null);
  let resolveDialog: ((value: string) => void) | undefined;
  function ask(title: string, message: string, choices: DialogChoice[]) {
    resolveDialog?.("cancel");
    dialog.value = { title, message, choices };
    return new Promise<string>((resolve) => {
      resolveDialog = resolve;
    });
  }
  function answer(choice: string) {
    dialog.value = null;
    resolveDialog?.(choice);
    resolveDialog = undefined;
  }
  function fail(e: unknown) {
    error.value = e instanceof Error ? e.message : String(e);
    return errorTicket;
  }
  function clearError(ticket: symbol | undefined) {
    if (ticket !== errorTicket) return false;
    error.value = "";
    return true;
  }
  return { notice, error, dialog, ask, answer, fail, clearError };
});
