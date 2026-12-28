// @vitest-environment jsdom
// T-076: a temporary password follows the same rule, with the same message,
// as a password a person chooses for themselves.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api.js', async (importOriginal) => {
  const real = await importOriginal();
  return Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => ({ id: 9 })) : v]));
});
const api = await import('../api.js');
const { InviteForm, ResetPasswordModal } = await import('../components/AdminPeople.jsx');
const { passwordProblem, MIN_PASSWORD_LENGTH } = await import('../passwordRule.js');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); vi.clearAllMocks(); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const type = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const MESSAGE = 'Password must be at least 6 characters';

describe('password rule', () => {
  it('is the 6 characters people already need for their own password', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(6);
    expect(passwordProblem('abc')).toBe(MESSAGE);
    expect(passwordProblem('abcdef')).toBe('');
  });

  it('Add person refuses abc with the same message, and sends nothing', async () => {
    await act(async () => { root.render(<InviteForm isSuperAdmin namespaces={[]} groups={[]} onDone={() => {}} />); });
    await act(async () => {
      type(host.querySelector('input[type=email], input[name*=email i], input[placeholder*=mail i]'), 'n@x.io');
      type(host.querySelector('input[name=new-user-username], input[placeholder*=sername]'), 'noah');
      type(host.querySelector('input[name=new-user-password]'), 'abc');
    });
    await act(async () => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(host.textContent).toContain(MESSAGE);
    expect(api.adminInviteUser).not.toHaveBeenCalled();
  });

  it('Reset password uses the same rule and message', async () => {
    await act(async () => { root.render(<ResetPasswordModal user={{ id: 4, username: 'noah' }} onClose={() => {}} onDone={() => {}} />); });
    const [a, b] = host.querySelectorAll('input[type=password]');
    await act(async () => { type(a, 'abc'); type(b, 'abc'); });
    await act(async () => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(host.textContent).toContain(MESSAGE);
    expect(api.adminResetPassword).not.toHaveBeenCalled();
    await act(async () => { type(a, 'abcdefg'); type(b, 'abcdefg'); });
    await act(async () => { host.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(api.adminResetPassword).toHaveBeenCalledWith(4, 'abcdefg');
  });
});
