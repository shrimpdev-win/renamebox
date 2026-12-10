// Open dialogs, innermost last (internal): only the top one handles keys, and
// the title-bar menus are out of reach while one is open.
import { useSyncExternalStore } from 'react';

const stack: object[] = [];
const listeners = new Set<() => void>();

const notify = () => listeners.forEach((listener) => listener());

export const dialogStack = {
  push(token: object) {
    stack.push(token);
    notify();
  },
  remove(token: object) {
    const index = stack.indexOf(token);
    if (index >= 0) stack.splice(index, 1);
    notify();
  },
  isTop: (token: object) => stack[stack.length - 1] === token,
};

export function useDialogOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => stack.length > 0,
    () => false,
  );
}
