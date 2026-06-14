/**
 * Auth UI Test Suite
 *
 * Tests for the authentication module covering:
 * - Form validation (empty, format, boundary)
 * - Login flow (success, error codes, loading, navigation)
 * - Register flow (success + auto-login, conflict, validation errors, navigation)
 * - Token management (auto-refresh, refresh failure, expiry logout)
 * - UI interactions (password toggle, alert dismiss, double-submit prevention)
 * - Accessibility (ARIA attributes, keyboard navigation)
 *
 * Stack: vitest + @testing-library/react + msw v2
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, act, within, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import App from './auth-ui.jsx';
// NOTE: auth-ui.jsx has module-level state (_accessToken, _abortRef).
// Test isolation is maintained because:
//   - logout() resets _accessToken to null
//   - _abortRef is only active during in-flight requests
//   - MSW handlers are reset via server.resetHandlers() in afterEach

// ============================================================
// MSW Server Setup
// ============================================================

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
});
afterAll(() => server.close());

// ============================================================
// Test Helpers
// ============================================================

const VALID_USER = {
  username: 'testuser',
  email: 'test@example.com',
  password: 'password1',
};

const MOCK_USER_DATA = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  username: 'testuser',
  email: 'test@example.com',
  created_at: '2025-01-01T00:00:00Z',
};

const MOCK_TOKEN_DATA = {
  access_token: 'mock-access-token-abc123',
  refresh_token: 'mock-refresh-token-xyz789',
  access_expires_in: 900,
  refresh_expires_in: 86400,
  token_type: 'Bearer',
};

const MOCK_REGISTER_RESPONSE = {
  code: 200,
  message: 'Registration successful',
  data: MOCK_USER_DATA,
};

const MOCK_NEW_TOKEN_DATA = {
  access_token: 'refreshed-access-token-new456',
  refresh_token: 'refreshed-refresh-token-new789',
  access_expires_in: 900,
  refresh_expires_in: 86400,
  token_type: 'Bearer',
};

/** Fill the login form with the given credentials */
async function fillLoginForm(loginId, password) {
  const loginInput = screen.getByTestId('login-field');
  const passwordInput = screen.getByTestId('login-password');
  await userEvent.type(loginInput, loginId);
  await userEvent.type(passwordInput, password);
}

/** Fill the register form with the given data */
async function fillRegisterForm({ username, email, password, confirmPassword }) {
  if (username) await userEvent.type(screen.getByTestId('register-username'), username);
  if (email) await userEvent.type(screen.getByTestId('register-email'), email);
  if (password) await userEvent.type(screen.getByTestId('register-password'), password);
  if (confirmPassword) {
    await userEvent.type(screen.getByTestId('register-confirmPassword'), confirmPassword);
  }
}

/** Submit the currently visible form */
function submitForm() {
  fireEvent.submit(screen.getByTestId('submit-btn'));
}

/** Helper: set up default successful login handler */
function mockLoginSuccess() {
  server.use(
    http.post('*/api/v1/auth/login', () =>
      HttpResponse.json({
        code: 200,
        message: 'Login successful',
        data: { user: MOCK_USER_DATA, tokens: MOCK_TOKEN_DATA },
      })
    )
  );
}

/** Helper: set up default successful register handler */
function mockRegisterSuccess() {
  server.use(
    http.post('*/api/v1/auth/register', () =>
      HttpResponse.json({
        code: 200,
        message: 'Registration successful',
        data: MOCK_USER_DATA,
      })
    )
  );
}

// ============================================================
// A. Form Validation Tests (P0)
// ============================================================

describe('A. Form Validation', () => {
  // -------------------------------------------------------
  // Registration Form
  // -------------------------------------------------------
  describe('Registration Form', () => {
    beforeEach(async () => {
      render(<App />);
      // Navigate to register page
      await userEvent.click(screen.getByTestId('switch-to-register'));
      expect(screen.getByTestId('register-page')).toBeInTheDocument();
    });

    it('shows validation errors when submitting an empty form', async () => {
      // Submit without typing anything
      submitForm();

      await waitFor(() => {
        expect(screen.getByTestId('register-username-error')).toHaveTextContent(
          'Username is required'
        );
        expect(screen.getByTestId('register-email-error')).toHaveTextContent(
          'Email is required'
        );
        expect(screen.getByTestId('register-password-error')).toHaveTextContent(
          'Password is required'
        );
        expect(screen.getByTestId('register-confirmPassword-error')).toHaveTextContent(
          'Please confirm your password'
        );
      });
    });

    it('rejects username shorter than 3 characters', async () => {
      submitForm();
      // Wait for initial validation to appear
      await waitFor(() => {
        expect(screen.getByTestId('register-username-error')).toBeInTheDocument();
      });

      // Type a too-short username; the field is now touched so real-time validation kicks in
      const input = screen.getByTestId('register-username');
      await userEvent.clear(input);
      await userEvent.type(input, 'ab');

      await waitFor(() => {
        expect(screen.getByTestId('register-username-error')).toHaveTextContent(
          'Username must be at least 3 characters'
        );
      });
    });

    it('rejects username longer than 32 characters', async () => {
      const longUsername = 'a'.repeat(33);
      await fillRegisterForm({ username: longUsername });
      submitForm();

      await waitFor(() => {
        expect(screen.getByTestId('register-username-error')).toHaveTextContent(
          'Username must be at most 32 characters'
        );
      });
    });

    it('accepts username of exactly 3 characters (lower boundary)', async () => {
      await fillRegisterForm({
        username: 'abc',
        email: 'test@example.com',
        password: 'password1',
        confirmPassword: 'password1',
      });

      mockRegisterSuccess();
      mockLoginSuccess();
      submitForm();

      // Should proceed past validation to the API call
      await waitFor(() => {
        expect(screen.queryByTestId('register-username-error')).not.toBeInTheDocument();
      });
    });

    it('accepts username of exactly 32 characters (upper boundary)', async () => {
      const maxUsername = 'a'.repeat(32);
      await fillRegisterForm({
        username: maxUsername,
        email: 'test@example.com',
        password: 'password1',
        confirmPassword: 'password1',
      });

      mockRegisterSuccess();
      mockLoginSuccess();
      submitForm();

      await waitFor(() => {
        expect(screen.queryByTestId('register-username-error')).not.toBeInTheDocument();
      });
    });

    it('rejects username with illegal characters (spaces, hyphens, symbols)', async () => {
      const illegalUsernames = ['user name', 'user-name', 'user@name', 'user.name', 'user!'];
      for (const bad of illegalUsernames) {
        // Re-render fresh for each sub-case
        cleanup();
        render(<App />);
        await userEvent.click(screen.getByTestId('switch-to-register'));

        await fillRegisterForm({
          username: bad,
          email: 'test@example.com',
          password: 'password1',
          confirmPassword: 'password1',
        });
        submitForm();

        await waitFor(() => {
          expect(screen.getByTestId('register-username-error')).toHaveTextContent(
            'Only letters, numbers and underscores allowed'
          );
        });
      }
    }, 30000);

    it('rejects invalid email formats', async () => {
      const invalidEmails = ['notanemail', 'missing@domain', '@nodomain.com', 'spaces in@email.com'];
      for (const bad of invalidEmails) {
        cleanup();
        render(<App />);
        await userEvent.click(screen.getByTestId('switch-to-register'));

        await fillRegisterForm({
          username: 'testuser',
          email: bad,
          password: 'password1',
          confirmPassword: 'password1',
        });
        submitForm();

        await waitFor(() => {
          expect(screen.getByTestId('register-email-error')).toHaveTextContent(
            'Please enter a valid email address'
          );
        });
      }
    }, 30000);

    it('rejects password shorter than 8 characters', async () => {
      await fillRegisterForm({
        username: 'testuser',
        email: 'test@example.com',
        password: 'Pa1',
        confirmPassword: 'Pa1',
      });
      submitForm();

      await waitFor(() => {
        expect(screen.getByTestId('register-password-error')).toHaveTextContent(
          'Password must be at least 8 characters'
        );
      });
    });

    it('rejects password with no letters (digits only)', async () => {
      await fillRegisterForm({
        username: 'testuser',
        email: 'test@example.com',
        password: '12345678',
        confirmPassword: '12345678',
      });
      submitForm();

      await waitFor(() => {
        expect(screen.getByTestId('register-password-error')).toHaveTextContent(
          'Password must contain at least one letter'
        );
      });
    });

    it('rejects password with no digits (letters only)', async () => {
      await fillRegisterForm({
        username: 'testuser',
        email: 'test@example.com',
        password: 'abcdefgh',
        confirmPassword: 'abcdefgh',
      });
      submitForm();

      await waitFor(() => {
        expect(screen.getByTestId('register-password-error')).toHaveTextContent(
          'Password must contain at least one digit'
        );
      });
    });

    it('rejects mismatched confirm password', async () => {
      await fillRegisterForm({
        username: 'testuser',
        email: 'test@example.com',
        password: 'password1',
        confirmPassword: 'differentpass1',
      });
      submitForm();

      await waitFor(() => {
        expect(screen.getByTestId('register-confirmPassword-error')).toHaveTextContent(
          'Passwords do not match'
        );
      });
    });

    it('accepts valid passwords with special characters (no special char requirement)', async () => {
      await fillRegisterForm({
        username: 'testuser',
        email: 'test@example.com',
        password: 'p@ssw0rd!#$',
        confirmPassword: 'p@ssw0rd!#$',
      });

      mockRegisterSuccess();
      mockLoginSuccess();
      submitForm();

      // No password validation errors should appear
      await waitFor(() => {
        expect(screen.queryByTestId('register-password-error')).not.toBeInTheDocument();
        expect(screen.queryByTestId('register-confirmPassword-error')).not.toBeInTheDocument();
      });
    });

    it('submits successfully when all fields are valid', async () => {
      mockRegisterSuccess();
      mockLoginSuccess();

      await fillRegisterForm({
        username: VALID_USER.username,
        email: VALID_USER.email,
        password: VALID_USER.password,
        confirmPassword: VALID_USER.password,
      });
      submitForm();

      // Success message should appear (auto-login follows after 800ms)
      await waitFor(() => {
        expect(screen.getByText('Registration successful! Logging you in...')).toBeInTheDocument();
      });

      // After auto-login completes, dashboard should be shown
      await waitFor(
        () => {
          expect(screen.getByTestId('dashboard')).toBeInTheDocument();
        },
        { timeout: 3000 }
      );
    });
  });

  // -------------------------------------------------------
  // Login Form
  // -------------------------------------------------------
  describe('Login Form', () => {
    beforeEach(() => {
      render(<App />);
      expect(screen.getByTestId('login-page')).toBeInTheDocument();
    });

    it('shows validation errors when submitting an empty login form', async () => {
      submitForm();

      await waitFor(() => {
        expect(screen.getByTestId('login-field-error')).toHaveTextContent(
          'Username or email is required'
        );
        expect(screen.getByTestId('login-password-error')).toHaveTextContent(
          'Password is required'
        );
      });
    });

    it('does NOT show inline errors on initial page load (touched state is empty)', () => {
      // Errors should not be visible before any user interaction
      expect(screen.queryByTestId('login-field-error')).not.toBeInTheDocument();
      expect(screen.queryByTestId('login-password-error')).not.toBeInTheDocument();
    });
  });
});

// ============================================================
// B. Login Flow Tests (P0)
// ============================================================

describe('B. Login Flow', () => {
  beforeEach(() => {
    render(<App />);
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
  });

  it('shows Dashboard on successful login', async () => {
    mockLoginSuccess();

    await fillLoginForm(VALID_USER.username, VALID_USER.password);
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });

    // Verify user info is displayed correctly
    expect(screen.getByTestId('user-info')).toHaveTextContent(MOCK_USER_DATA.username);
    expect(screen.getByTestId('user-info')).toHaveTextContent(MOCK_USER_DATA.email);
    expect(screen.getByTestId('user-id')).toHaveTextContent(MOCK_USER_DATA.id);
  });

  it('displays token details on Dashboard after login', async () => {
    mockLoginSuccess();

    await fillLoginForm(VALID_USER.username, VALID_USER.password);
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });

    expect(screen.getByTestId('token-info')).toBeInTheDocument();
    expect(screen.getByTestId('access-token')).toHaveTextContent(MOCK_TOKEN_DATA.access_token);
    expect(screen.getByTestId('refresh-token')).toHaveTextContent(MOCK_TOKEN_DATA.refresh_token);
  });

  it('shows "Invalid credentials" error on 40101 response', async () => {
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          { code: 40101, message: 'Invalid credentials', data: null },
          { status: 401 }
        )
      )
    );

    await fillLoginForm('wronguser', 'wrongpass1');
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toHaveTextContent(
        'Invalid username/email or password'
      );
    });
  });

  it('shows generic error message for unknown error codes', async () => {
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          { code: 50000, message: 'Internal server error', data: null },
          { status: 500 }
        )
      )
    );

    await fillLoginForm(VALID_USER.username, VALID_USER.password);
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toHaveTextContent('Internal server error');
    });
  });

  it('disables submit button while login request is in-flight', async () => {
    let resolveLogin;
    server.use(
      http.post('*/api/v1/auth/login', async () => {
        await new Promise((r) => {
          resolveLogin = r;
        });
        return HttpResponse.json({
          code: 200,
          message: 'OK',
          data: { user: MOCK_USER_DATA, tokens: MOCK_TOKEN_DATA },
        });
      })
    );

    await fillLoginForm(VALID_USER.username, VALID_USER.password);
    submitForm();

    // After form submission, the button should be disabled while awaiting the API
    await waitFor(() => {
      expect(screen.getByTestId('submit-btn')).toBeDisabled();
    });

    // Resolve the pending login request
    resolveLogin();

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });
  });

  it('navigates to register page when "Create one" is clicked', async () => {
    await userEvent.click(screen.getByTestId('switch-to-register'));

    expect(screen.getByTestId('register-page')).toBeInTheDocument();
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('Create your account');
  });

  it('shows network error message when fetch fails (no server response)', async () => {
    // HttpResponse.error() simulates a network-level failure (DNS, CORS, offline)
    server.use(
      http.post('*/api/v1/auth/login', () => HttpResponse.error())
    );

    await fillLoginForm(VALID_USER.username, VALID_USER.password);
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toHaveTextContent(
        /network error/i
      );
    });
    // Should remain on login page
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
  });

  it('clears global error when user starts typing', async () => {
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          { code: 40101, message: 'Invalid credentials', data: null },
          { status: 401 }
        )
      )
    );

    await fillLoginForm('wronguser', 'wrongpass1');
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toBeInTheDocument();
    });

    // Start typing — error should be cleared
    const loginInput = screen.getByTestId('login-field');
    await userEvent.type(loginInput, 'x');

    await waitFor(() => {
      expect(screen.queryByTestId('alert')).not.toBeInTheDocument();
    });
  });
});

// ============================================================
// C. Register Flow Tests (P0)
// ============================================================

describe('C. Register Flow', () => {
  beforeEach(async () => {
    render(<App />);
    await userEvent.click(screen.getByTestId('switch-to-register'));
    expect(screen.getByTestId('register-page')).toBeInTheDocument();
  });

  it('shows success message on successful registration (before auto-login)', async () => {
    mockRegisterSuccess();
    mockLoginSuccess();

    await fillRegisterForm({
      username: VALID_USER.username,
      email: VALID_USER.email,
      password: VALID_USER.password,
      confirmPassword: VALID_USER.password,
    });
    submitForm();

    await waitFor(() => {
      expect(
        screen.getByText('Registration successful! Logging you in...')
      ).toBeInTheDocument();
    });
  });

  it('shows "already registered" error on 40901 conflict', async () => {
    server.use(
      http.post('*/api/v1/auth/register', () =>
        HttpResponse.json(
          { code: 40901, message: 'Conflict', data: null },
          { status: 409 }
        )
      )
    );

    await fillRegisterForm({
      username: 'existinguser',
      email: 'existing@example.com',
      password: 'password1',
      confirmPassword: 'password1',
    });
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toHaveTextContent(
        'This username or email is already registered'
      );
    });
  });

  it('displays field-level errors on 42201 validation error', async () => {
    server.use(
      http.post('*/api/v1/auth/register', () =>
        HttpResponse.json(
          {
            code: 42201,
            message: 'Validation failed',
            data: {
              errors: [
                { field: 'username', message: 'This username is taken' },
                { field: 'email', message: 'This email is already in use' },
              ],
            },
          },
          { status: 422 }
        )
      )
    );

    await fillRegisterForm({
      username: 'takenuser',
      email: 'taken@example.com',
      password: 'password1',
      confirmPassword: 'password1',
    });
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('register-username-error')).toHaveTextContent(
        'This username is taken'
      );
      expect(screen.getByTestId('register-email-error')).toHaveTextContent(
        'This email is already in use'
      );
    });
  });

  it('navigates back to login page when "Sign in" is clicked', async () => {
    await userEvent.click(screen.getByTestId('switch-to-login'));

    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('register-page')).not.toBeInTheDocument();
    expect(screen.getByTestId('page-title')).toHaveTextContent('Welcome back');
  });

  it('shows generic error for unknown error codes during registration', async () => {
    server.use(
      http.post('*/api/v1/auth/register', () =>
        HttpResponse.json(
          { code: 50000, message: 'Something went wrong', data: null },
          { status: 500 }
        )
      )
    );

    await fillRegisterForm({
      username: VALID_USER.username,
      email: VALID_USER.email,
      password: VALID_USER.password,
      confirmPassword: VALID_USER.password,
    });
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toHaveTextContent('Something went wrong');
    });
  });

  it('shows network error message when register request fails (no server response)', async () => {
    server.use(
      http.post('*/api/v1/auth/register', () => HttpResponse.error())
    );

    await fillRegisterForm({
      username: VALID_USER.username,
      email: VALID_USER.email,
      password: VALID_USER.password,
      confirmPassword: VALID_USER.password,
    });
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toHaveTextContent(/network error/i);
    });
    // Should remain on register page
    expect(screen.getByTestId('register-page')).toBeInTheDocument();
  });

  // BUG-001 (FIXED): After successful registration, if auto-login fails,
  // the user should see a guidance message "Account created! Please sign in manually."
  it('shows guidance message when auto-login fails after successful registration', async () => {
    server.use(
      http.post('*/api/v1/auth/register', () =>
        HttpResponse.json(MOCK_REGISTER_RESPONSE)
      ),
      // Auto-login fails with invalid credentials
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          { code: 40101, message: 'Invalid credentials', data: null },
          { status: 401 }
        )
      ),
    );

    // beforeEach already rendered App and navigated to register page

    await fillRegisterForm({
      username: VALID_USER.username,
      email: VALID_USER.email,
      password: VALID_USER.password,
      confirmPassword: VALID_USER.password,
    });

    submitForm();

    // Step 1: Success message appears after registration succeeds
    await waitFor(
      () =>
        expect(screen.getByTestId('alert')).toHaveTextContent(
          /registration successful/i,
        ),
      { timeout: 3000 },
    );

    // Step 2: After the 800ms delay + failed login, guidance message replaces it
    // Using real timers — the 800ms delay completes naturally
    await waitFor(
      () =>
        expect(screen.getByTestId('alert')).toHaveTextContent(
          /account created.*sign in manually/i,
        ),
      { timeout: 5000 },
    );

    // User is NOT on the dashboard (auto-login failed)
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();

    // User stays on the register page (can manually navigate to login)
    expect(screen.getByTestId('register-page')).toBeInTheDocument();
  }, 15000);
});

// ============================================================
// D. Token Management Tests (P0)
// ============================================================

describe('D. Token Management', () => {
  /**
   * Helper: log in using fireEvent (works under fake timers) and wait for dashboard.
   * Must be called AFTER vi.useFakeTimers().
   */
  async function performLogin() {
    mockLoginSuccess();
    render(<App />);

    // Use fireEvent instead of userEvent.type — no internal timers needed
    fireEvent.change(screen.getByTestId('login-field'), {
      target: { value: VALID_USER.username },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: VALID_USER.password },
    });

    submitForm();

    // Flush the async login promise and React updates
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('automatically refreshes the access token before expiry', async () => {
    vi.useFakeTimers();
    let refreshCalled = false;

    server.use(
      http.post('*/api/v1/auth/refresh', () => {
        refreshCalled = true;
        return HttpResponse.json({
          code: 200,
          message: 'Token refreshed',
          data: MOCK_NEW_TOKEN_DATA,
        });
      })
    );

    await performLogin();

    // Verify we're on the dashboard with the original token
    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('access-token')).toHaveTextContent(MOCK_TOKEN_DATA.access_token);

    // Advance to just before the refresh threshold (900 - 60 - 1 = 839s)
    await act(async () => {
      vi.advanceTimersByTime(839_000);
    });
    expect(refreshCalled).toBe(false);

    // Advance past the refresh threshold (840s = 900 - 60)
    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(refreshCalled).toBe(true);
    vi.useRealTimers();
  });

  it('logs out the user when token refresh fails and access token expires', async () => {
    vi.useFakeTimers();

    server.use(
      http.post('*/api/v1/auth/refresh', () =>
        HttpResponse.json(
          { code: 40101, message: 'Refresh token invalid', data: null },
          { status: 401 }
        )
      )
    );

    await performLogin();
    expect(screen.getByTestId('dashboard')).toBeInTheDocument();

    // Advance past BOTH the refresh timer (840s) and the logout timer (900s)
    await act(async () => {
      vi.advanceTimersByTime(901_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('forces logout when access token expires (logout timer fires)', async () => {
    vi.useFakeTimers();
    mockLoginSuccess();
    render(<App />);

    fireEvent.change(screen.getByTestId('login-field'), {
      target: { value: VALID_USER.username },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: VALID_USER.password },
    });
    submitForm();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('dashboard')).toBeInTheDocument();

    // Advance past the full access token lifetime (900s)
    await act(async () => {
      vi.advanceTimersByTime(901_000);
    });

    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('logout button clears user state and returns to login page', async () => {
    mockLoginSuccess();
    render(<App />);

    await fillLoginForm(VALID_USER.username, VALID_USER.password);
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });

    await userEvent.click(screen.getByTestId('logout-btn'));

    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
  }, 15000);
});

// ============================================================
// E. UI Interaction Tests (P1)
// ============================================================

describe('E. UI Interactions', () => {
  beforeEach(() => {
    render(<App />);
  });

  it('toggles password visibility from hidden to visible and back (login form)', async () => {
    const passwordInput = screen.getByTestId('login-password');
    const toggleBtn = screen.getByTestId('login-password-toggle');

    // Initially password is hidden (type="password")
    expect(passwordInput).toHaveAttribute('type', 'password');
    expect(toggleBtn).toHaveAttribute('aria-label', 'Show password');

    // Click toggle → password becomes visible
    await userEvent.click(toggleBtn);
    expect(passwordInput).toHaveAttribute('type', 'text');
    expect(toggleBtn).toHaveAttribute('aria-label', 'Hide password');

    // Click toggle again → password is hidden again
    await userEvent.click(toggleBtn);
    expect(passwordInput).toHaveAttribute('type', 'password');
    expect(toggleBtn).toHaveAttribute('aria-label', 'Show password');
  });

  it('toggles password visibility for both password fields on register form', async () => {
    await userEvent.click(screen.getByTestId('switch-to-register'));

    const pwInput = screen.getByTestId('register-password');
    const pwToggle = screen.getByTestId('register-password-toggle');
    const cpInput = screen.getByTestId('register-confirmPassword');
    const cpToggle = screen.getByTestId('register-confirmPassword-toggle');

    // Both start as password type
    expect(pwInput).toHaveAttribute('type', 'password');
    expect(cpInput).toHaveAttribute('type', 'password');

    // Toggle password field
    await userEvent.click(pwToggle);
    expect(pwInput).toHaveAttribute('type', 'text');
    expect(cpInput).toHaveAttribute('type', 'password'); // confirm unaffected

    // Toggle confirm password field
    await userEvent.click(cpToggle);
    expect(pwInput).toHaveAttribute('type', 'text'); // still text
    expect(cpInput).toHaveAttribute('type', 'text');
  });

  it('dismisses a global error alert when the dismiss button is clicked', async () => {
    // Trigger an error to show the alert
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          { code: 40101, message: 'Invalid credentials', data: null },
          { status: 401 }
        )
      )
    );

    await fillLoginForm('baduser', 'badpass1');
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert')).toBeInTheDocument();
    });

    // Click the dismiss button
    await userEvent.click(screen.getByTestId('alert-dismiss'));

    // Alert should be gone
    expect(screen.queryByTestId('alert')).not.toBeInTheDocument();
  });

  it('prevents duplicate form submissions while loading', async () => {
    let loginCallCount = 0;

    server.use(
      http.post('*/api/v1/auth/login', async () => {
        loginCallCount++;
        // Simulate a slow API to keep loading state active
        await new Promise((r) => setTimeout(r, 500));
        return HttpResponse.json({
          code: 200,
          message: 'OK',
          data: { user: MOCK_USER_DATA, tokens: MOCK_TOKEN_DATA },
        });
      })
    );

    await fillLoginForm(VALID_USER.username, VALID_USER.password);

    // First submit
    submitForm();

    // Wait for button to become disabled (loading state)
    await waitFor(() => {
      expect(screen.getByTestId('submit-btn')).toBeDisabled();
    });

    // Attempt a second submit while loading — fireEvent.submit on a disabled button
    // should be a no-op in the browser, but we verify the API is only called once
    fireEvent.submit(screen.getByTestId('submit-btn'));

    // Wait for the first request to complete
    await waitFor(() => {
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    });

    // The API should only have been called once
    expect(loginCallCount).toBe(1);
  });
});

// ============================================================
// F. Accessibility Tests (P1)
// ============================================================

describe('F. Accessibility', () => {
  it('sets aria-invalid on inputs with validation errors', async () => {
    render(<App />);
    await userEvent.click(screen.getByTestId('switch-to-register'));

    // Submit empty form to trigger validation
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('register-username')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByTestId('register-email')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByTestId('register-password')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByTestId('register-confirmPassword')).toHaveAttribute(
        'aria-invalid',
        'true'
      );
    });
  });

  it('does NOT set aria-invalid on valid inputs', async () => {
    render(<App />);

    // Before any interaction, inputs should not have aria-invalid="true"
    const loginInput = screen.getByTestId('login-field');
    const passwordInput = screen.getByTestId('login-password');

    expect(loginInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('associates error messages with inputs via aria-describedby', async () => {
    render(<App />);
    await userEvent.click(screen.getByTestId('switch-to-register'));

    submitForm();

    await waitFor(() => {
      const usernameInput = screen.getByTestId('register-username');
      expect(usernameInput).toHaveAttribute('aria-describedby', 'register-username-error');

      const errorEl = screen.getByTestId('register-username-error');
      expect(errorEl).toHaveAttribute('id', 'register-username-error');
      expect(errorEl).toHaveAttribute('role', 'alert');
    });
  });

  it('uses role="alert" on global alert banners', async () => {
    render(<App />);

    // Trigger a login error to display the alert
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          { code: 40101, message: 'Invalid credentials', data: null },
          { status: 401 }
        )
      )
    );

    await fillLoginForm('bad', 'bad1bad1');
    submitForm();

    await waitFor(() => {
      const alert = screen.getByTestId('alert');
      expect(alert).toHaveAttribute('role', 'alert');
    });
  });

  it('labels password toggle buttons with descriptive aria-label', async () => {
    render(<App />);

    const toggleBtn = screen.getByTestId('login-password-toggle');
    expect(toggleBtn).toHaveAttribute('aria-label', 'Show password');

    await userEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-label', 'Hide password');
  });

  it('dismiss button has aria-label "Dismiss message"', async () => {
    render(<App />);

    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          { code: 40101, message: 'Invalid credentials', data: null },
          { status: 401 }
        )
      )
    );

    await fillLoginForm('bad', 'bad1bad1');
    submitForm();

    await waitFor(() => {
      expect(screen.getByTestId('alert-dismiss')).toHaveAttribute(
        'aria-label',
        'Dismiss message'
      );
    });
  });

  it('supports keyboard Tab navigation through form fields', async () => {
    render(<App />);

    // Tab through login form fields in expected order:
    // login-field → login-password → submit-btn → switch-to-register
    const loginInput = screen.getByTestId('login-field');
    const passwordInput = screen.getByTestId('login-password');
    const submitBtn = screen.getByTestId('submit-btn');
    const switchBtn = screen.getByTestId('switch-to-register');

    // Focus the first input
    loginInput.focus();
    expect(document.activeElement).toBe(loginInput);

    // Tab to password
    await userEvent.tab();
    expect(document.activeElement).toBe(passwordInput);

    // Tab to submit button
    await userEvent.tab();
    expect(document.activeElement).toBe(submitBtn);

    // Tab to switch-to-register link
    await userEvent.tab();
    expect(document.activeElement).toBe(switchBtn);
  });

  it('password toggle button has tabIndex={-1} (excluded from tab order)', () => {
    render(<App />);

    const toggleBtn = screen.getByTestId('login-password-toggle');
    expect(toggleBtn).toHaveAttribute('tabindex', '-1');
  });
});
