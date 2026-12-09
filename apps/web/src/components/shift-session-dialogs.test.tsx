// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConfirmShiftLogoutDialog, ConfirmShiftStartDialog } from './shift-session-dialogs';

afterEach(cleanup);

describe('shift confirmation dialogs', () => {
  it('shows the authenticated cashier identity and allows cancel without confirming', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmShiftStartDialog
        displayName="Morning Cashier"
        username="morning"
        busy={false}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText('Morning Cashier')).toBeTruthy();
    expect(screen.getByText('@morning')).toBeTruthy();
    expect(screen.getByText(/All sales and transactions during this shift/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('requests a single start confirmation under the displayed account', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmShiftStartDialog
        displayName="Cashier"
        username="cashier-1"
        busy={false}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yes, Start My Shift' }));

    expect(onConfirm).toHaveBeenCalledWith(0);
  });

  it('requires a logout choice after close and offers retry when logout failed', () => {
    const onLogout = vi.fn();
    const onStay = vi.fn();
    render(
      <ConfirmShiftLogoutDialog
        busy={false}
        error="Logout failed. Your session is still active."
        onLogout={onLogout}
        onStay={onStay}
      />,
    );

    expect(screen.getByText(/Your shift has been closed successfully/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('session is still active');
    fireEvent.click(screen.getByRole('button', { name: 'Retry Logout' }));
    expect(onLogout).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Stay Logged In' }));
    expect(onStay).toHaveBeenCalledOnce();
  });
});
