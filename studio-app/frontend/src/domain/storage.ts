export const storage = {
  read<T>(key: string, fallback: T): T {
    try {
      return (
        JSON.parse(localStorage.getItem(`tart:${key}`) ?? "null") ?? fallback
      );
    } catch {
      return fallback;
    }
  },
  write(key: string, value: unknown): boolean {
    try {
      localStorage.setItem(`tart:${key}`, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(`tart:${key}`);
    } catch {
      /* Private browsing may disable storage. */
    }
  },
};
