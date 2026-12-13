import { randomInt } from 'node:crypto';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

export function temporaryPassword(): string {
  // Rejection sampling keeps all valid passwords equally likely.
  for (;;) {
    const value = Array.from(
      { length: 12 },
      () => alphabet[randomInt(alphabet.length)],
    ).join('');
    if (/[A-Z]/.test(value) && /[a-z]/.test(value) && /[2-9]/.test(value))
      return value;
  }
}
