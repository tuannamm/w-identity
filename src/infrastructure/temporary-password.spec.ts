import { randomInt } from 'node:crypto';
import { temporaryPassword } from './temporary-password';

jest.mock('node:crypto', () => ({
  randomInt: jest.fn(jest.requireActual('node:crypto').randomInt),
}));

it('uses crypto randomness and includes every required class without ambiguous characters', () => {
  for (let i = 0; i < 100; i++) {
    const password = temporaryPassword();
    expect(password).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(password).not.toMatch(/[0Oo1lI]/);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[2-9]/);
  }
  expect(randomInt).toHaveBeenCalled();
});
