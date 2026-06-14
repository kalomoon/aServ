import React, {
  Component,
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';

// ============================================================
// Configuration
// API_BASE_URL is configurable via the Vite environment variable
// VITE_API_BASE_URL.  When the variable is absent (e.g. local
// development), the value falls back to http://localhost:8000.
// Set it in your .env file or via the build tool:
//   VITE_API_BASE_URL=https://api.example.com
// ============================================================

const API_BASE_URL =
  (typeof import.meta !== 'undefined' &&
    import.meta.env &&
    import.meta.env.VITE_API_BASE_URL) ||
  'http://localhost:8000';

// ============================================================
// API Client
// ============================================================

let _accessToken = null;
const _abortRef = { controller: null };

// ============================================================
// Token Persistence Helpers
// NOTE: localStorage is vulnerable to XSS. Acceptable for current
// project scope. Migrate to httpOnly cookies for production use.
// ============================================================

const STORAGE_KEYS = {
  accessToken: 'auth_access_token',
  refreshToken: 'auth_refresh_token',
};

function saveTokensToStorage(accessToken, refreshToken) {
  try {
    localStorage.setItem(STORAGE_KEYS.accessToken, accessToken);
    localStorage.setItem(STORAGE_KEYS.refreshToken, refreshToken);
  } catch {
    // Storage unavailable (private browsing, quota exceeded, etc.)
  }
}

function clearTokensFromStorage() {
  try {
    localStorage.removeItem(STORAGE_KEYS.accessToken);
    localStorage.removeItem(STORAGE_KEYS.refreshToken);
  } catch {
    // Storage unavailable
  }
}

function loadTokensFromStorage() {
  try {
    return {
      accessToken: localStorage.getItem(STORAGE_KEYS.accessToken),
      refreshToken: localStorage.getItem(STORAGE_KEYS.refreshToken),
    };
  } catch {
    return { accessToken: null, refreshToken: null };
  }
}

/**
 * Check if a JWT is expired by decoding the payload (no signature verification).
 * Signature verification is handled server-side.
 */
function isTokenExpired(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const payload = JSON.parse(atob(parts[1]));
    if (!payload.exp) return true;
    return Date.now() >= payload.exp * 1000;
  } catch {
    return true; // Treat decode failure as expired
  }
}

async function apiClient(endpoint, body) {
  if (_abortRef.controller) _abortRef.controller.abort();
  _abortRef.controller = new AbortController();

  const headers = { 'Content-Type': 'application/json' };
  if (_accessToken) headers['Authorization'] = `Bearer ${_accessToken}`;

  try {
    const res = await fetch(`${API_BASE_URL}${endpoint}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: _abortRef.controller.signal,
    });

    const data = await res.json();

    if (!res.ok) {
      const err = new Error(data.message || 'Request failed');
      err.status = res.status;
      err.code = data.code;
      err.data = data.data;
      throw err;
    }

    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    if (err.status) throw err;
    const netErr = new Error('Network error. Please check your connection.');
    netErr.status = 0;
    throw netErr;
  }
}

function cancelPendingRequests() {
  if (_abortRef.controller) {
    _abortRef.controller.abort();
    _abortRef.controller = null;
  }
}

// ============================================================
// Validation
// ============================================================

function validateUsername(value) {
  if (!value) return 'Username is required';
  if (value.length < 3) return 'Username must be at least 3 characters';
  if (value.length > 32) return 'Username must be at most 32 characters';
  if (!/^[a-zA-Z0-9_]+$/.test(value))
    return 'Only letters, numbers and underscores allowed';
  return '';
}

function validateEmail(value) {
  if (!value) return 'Email is required';
  if (value.length > 255) return 'Email must be at most 255 characters';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
    return 'Please enter a valid email address';
  return '';
}

function validatePassword(value) {
  if (!value) return 'Password is required';
  if (value.length < 8) return 'Password must be at least 8 characters';
  if (value.length > 128) return 'Password must be at most 128 characters';
  if (!/[a-zA-Z]/.test(value)) return 'Password must contain at least one letter';
  if (!/[0-9]/.test(value)) return 'Password must contain at least one digit';
  return '';
}

function validateConfirmPassword(value, password) {
  if (!value) return 'Please confirm your password';
  if (value !== password) return 'Passwords do not match';
  return '';
}

// ============================================================
// Auth Context
// ============================================================

const AuthContext = createContext(null);

function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [tokens, setTokensState] = useState(null);
  const [loading, setLoading] = useState(false);
  const refreshTimerRef = useRef(null);
  const logoutTimerRef = useRef(null);

  const clearTimers = useCallback(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    if (logoutTimerRef.current) {
      clearTimeout(logoutTimerRef.current);
      logoutTimerRef.current = null;
    }
  }, []);

  // ----- Token storage + auto-refresh / auto-logout scheduling -----

  const setTokens = useCallback(
    (userData, tokenData) => {
      clearTimers();

      if (userData) setUser(userData);
      _accessToken = tokenData.access_token;
      setTokensState({ ...tokenData });
      saveTokensToStorage(tokenData.access_token, tokenData.refresh_token);

      const accessMs = (tokenData.access_expires_in || 900) * 1000;
      const refreshMs = Math.max(accessMs - 60_000, 5_000);

      // Auto-refresh 1 minute before access token expires
      refreshTimerRef.current = setTimeout(async () => {
        try {
          const res = await apiClient('/api/v1/auth/refresh', {
            refresh_token: tokenData.refresh_token,
          });
          setTokens(userData, res.data);
        } catch {
          // Refresh failed — the logout timer below acts as a safety net.
          // On next API call, a 401 will also trigger logout.
        }
      }, refreshMs);

      // Auto-logout when access token actually expires
      logoutTimerRef.current = setTimeout(() => {
        _accessToken = null;
        cancelPendingRequests();
        setUser(null);
        setTokensState(null);
      }, accessMs);
    },
    [clearTimers],
  );

  // ----- Restore session on mount + cleanup on unmount -----

  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;

    const restoreSession = async () => {
      const { accessToken, refreshToken } = loadTokensFromStorage();
      if (!accessToken || !refreshToken) return;

      if (!isTokenExpired(accessToken)) {
        // Valid token — restore session (user data not persisted; profile shown after next API call or re-login)
        setTokens(null, {
          access_token: accessToken,
          refresh_token: refreshToken,
          access_expires_in: 900,
          refresh_expires_in: 86400,
          token_type: 'Bearer',
        });
        return;
      }

      // Access token expired — attempt refresh
      try {
        const res = await apiClient('/api/v1/auth/refresh', {
          refresh_token: refreshToken,
        });
        setTokens(null, res.data);
      } catch {
        // Refresh failed — clear storage, stay logged out
        clearTokensFromStorage();
      }
    };

    restoreSession();
    return () => clearTimers();
  }, [clearTimers, setTokens]);

  // ----- Auth actions -----

  const login = useCallback(
    async (loginId, password) => {
      setLoading(true);
      try {
        const res = await apiClient('/api/v1/auth/login', {
          login: loginId,
          password,
        });
        setTokens(res.data.user, res.data.tokens);
        return res;
      } catch (err) {
        setLoading(false);
        throw err;
      }
    },
    [setTokens],
  );

  const register = useCallback(async (username, email, password) => {
    setLoading(true);
    try {
      const res = await apiClient('/api/v1/auth/register', {
        username,
        email,
        password,
      });
      setLoading(false);
      return res;
    } catch (err) {
      setLoading(false);
      throw err;
    }
  }, []);

  const logout = useCallback(() => {
    clearTimers();
    _accessToken = null;
    clearTokensFromStorage();
    cancelPendingRequests();
    setUser(null);
    setTokensState(null);
    setLoading(false);
  }, [clearTimers]);

  const value = {
    user,
    tokens,
    loading,
    isAuthenticated: !!user,
    login,
    register,
    logout,
    setTokens,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// ============================================================
// FormInput  —  Reusable form field
// ============================================================

function FormInput({
  id,
  label,
  type = 'text',
  value,
  onChange,
  error,
  placeholder,
  disabled,
  autoComplete,
  autoFocus,
}) {
  const [showPassword, setShowPassword] = useState(false);
  const isPassword = type === 'password';
  const resolvedType = isPassword && showPassword ? 'text' : type;

  return (
    <div className="space-y-1.5">
      <label
        htmlFor={id}
        className="block text-sm font-medium text-gray-700"
      >
        {label}
      </label>

      <div className="relative">
        <input
          id={id}
          name={id}
          data-testid={id}
          type={resolvedType}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          className={[
            'block w-full rounded-lg border px-3.5 py-2.5 text-sm',
            'shadow-sm transition-colors duration-150',
            'placeholder:text-gray-400',
            'focus:outline-none focus:ring-2 focus:ring-offset-0',
            isPassword ? 'pr-11' : '',
            error
              ? 'border-red-300 text-red-900 focus:border-red-500 focus:ring-red-500/20'
              : 'border-gray-300 text-gray-900 focus:border-indigo-500 focus:ring-indigo-500/20',
            disabled ? 'cursor-not-allowed bg-gray-50 opacity-60' : 'bg-white',
          ]
            .filter(Boolean)
            .join(' ')}
        />

        {isPassword && (
          <button
            type="button"
            data-testid={`${id}-toggle`}
            onClick={() => setShowPassword((s) => !s)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            className="absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400 hover:text-gray-600 transition-colors"
            tabIndex={-1}
          >
            {showPassword ? (
              <svg
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"
                />
              </svg>
            ) : (
              <svg
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"
                />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                />
              </svg>
            )}
          </button>
        )}
      </div>

      {error && (
        <p
          id={`${id}-error`}
          data-testid={`${id}-error`}
          role="alert"
          className="text-sm text-red-600 animate-in fade-in"
        >
          {error}
        </p>
      )}
    </div>
  );
}

// ============================================================
// Alert  —  Global message banner
// ============================================================

function Alert({ type, message, onDismiss }) {
  if (!message) return null;

  const styles =
    type === 'success'
      ? 'bg-green-50 text-green-800 border-green-200'
      : type === 'warning'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-red-50 text-red-800 border-red-200';

  return (
    <div
      data-testid="alert"
      role="alert"
      className={`flex items-start gap-2 rounded-lg border p-3.5 text-sm ${styles}`}
    >
      <span className="flex-1">{message}</span>
      {onDismiss && (
        <button
          onClick={onDismiss}
          data-testid="alert-dismiss"
          aria-label="Dismiss message"
          className="shrink-0 rounded p-0.5 opacity-60 hover:opacity-100 transition-opacity"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      )}
    </div>
  );
}

// ============================================================
// SubmitButton  —  Button with loading spinner
// ============================================================

function SubmitButton({ loading, disabled, children, loadingText }) {
  return (
    <button
      type="submit"
      disabled={loading || disabled}
      data-testid="submit-btn"
      className={[
        'relative flex w-full items-center justify-center rounded-lg px-4 py-2.5',
        'text-sm font-semibold text-white shadow-sm transition-all duration-150',
        'focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2',
        loading || disabled
          ? 'cursor-not-allowed bg-indigo-400'
          : 'bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700',
      ].join(' ')}
    >
      {loading && (
        <svg
          className="mr-2 h-4 w-4 animate-spin"
          fill="none"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="4"
          />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
          />
        </svg>
      )}
      {loading && loadingText ? loadingText : children}
    </button>
  );
}

// ============================================================
// RegisterPage
// ============================================================

function RegisterPage({ onSwitchToLogin }) {
  const { register, login, loading } = useAuth();

  const [form, setForm] = useState({
    username: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  const [errors, setErrors] = useState({});
  const [touched, setTouched] = useState({});
  const [globalError, setGlobalError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const validators = {
    username: validateUsername,
    email: validateEmail,
    password: validatePassword,
    confirmPassword: (v) => validateConfirmPassword(v, form.password),
  };

  const handleChange = useCallback(
    (field) => (value) => {
      setForm((prev) => {
        const next = { ...prev, [field]: value };
        // Re-validate touched fields in real time
        if (touched[field] || field === 'password') {
          setErrors((prevErr) => {
            const updated = { ...prevErr };
            const err = validators[field]
              ? field === 'confirmPassword'
                ? validateConfirmPassword(next.confirmPassword, next.password)
                : validators[field](value)
              : '';
            if (err) updated[field] = err;
            else delete updated[field];
            // When password changes, re-validate confirm if it was touched
            if (field === 'password' && touched.confirmPassword) {
              const cpErr = validateConfirmPassword(
                next.confirmPassword,
                next.password,
              );
              if (cpErr) updated.confirmPassword = cpErr;
              else delete updated.confirmPassword;
            }
            return updated;
          });
        }
        return next;
      });
      setGlobalError('');
      setSuccessMsg('');
    },
    [touched],
  );

  const handleBlur = useCallback(
    (field) => () => {
      setTouched((prev) => ({ ...prev, [field]: true }));
      const err =
        field === 'confirmPassword'
          ? validateConfirmPassword(form.confirmPassword, form.password)
          : validators[field]
            ? validators[field](form[field])
            : '';
      setErrors((prev) => {
        const next = { ...prev };
        if (err) next[field] = err;
        else delete next[field];
        return next;
      });
    },
    [form],
  );

  const handleSubmit = useCallback(
    async (e) => {
      e.preventDefault();
      setGlobalError('');
      setSuccessMsg('');

      // Validate all fields
      const allErrors = {};
      allErrors.username = validateUsername(form.username);
      allErrors.email = validateEmail(form.email);
      allErrors.password = validatePassword(form.password);
      allErrors.confirmPassword = validateConfirmPassword(
        form.confirmPassword,
        form.password,
      );

      const filtered = Object.fromEntries(
        Object.entries(allErrors).filter(([, v]) => v),
      );
      setErrors(filtered);
      setTouched({ username: true, email: true, password: true, confirmPassword: true });

      if (Object.keys(filtered).length > 0) return;

      let registered = false;
      try {
        await register(form.username, form.email, form.password);
        registered = true;
        setSuccessMsg('Registration successful! Logging you in...');

        // Auto-login after a brief pause so the user sees the success message
        await new Promise((r) => setTimeout(r, 800));
        await login(form.username, form.password);
      } catch (err) {
        if (err.name === 'AbortError') return;

        // Registration succeeded but auto-login failed — guide user to login page
        if (registered) {
          setSuccessMsg('');
          setGlobalError('Account created! Please sign in manually.');
          return;
        }

        if (err.code === 42201 && err.data?.errors) {
          const fieldErrors = {};
          err.data.errors.forEach((fe) => {
            fieldErrors[fe.field] = fe.message;
          });
          setErrors(fieldErrors);
        } else if (err.code === 40901) {
          setGlobalError('This username or email is already registered.');
        } else {
          setGlobalError(err.message || 'Registration failed. Please try again.');
        }
      }
    },
    [form, register, login],
  );

  return (
    <div data-testid="register-page">
      <div className="mb-8 text-center">
        <h1
          data-testid="page-title"
          className="text-2xl font-bold tracking-tight text-gray-900"
        >
          Create your account
        </h1>
        <p className="mt-2 text-sm text-gray-500">
          Get started with your free account today
        </p>
      </div>

      <Alert
        type="error"
        message={globalError}
        onDismiss={() => setGlobalError('')}
      />
      <Alert
        type="success"
        message={successMsg}
        onDismiss={() => setSuccessMsg('')}
      />

      <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-5">
        <div onBlur={handleBlur('username')}>
          <FormInput
            id="register-username"
            label="Username"
            value={form.username}
            onChange={handleChange('username')}
            error={touched.username ? errors.username : undefined}
            placeholder="e.g. johndoe"
            disabled={loading}
            autoComplete="username"
            autoFocus
          />
        </div>

        <div onBlur={handleBlur('email')}>
          <FormInput
            id="register-email"
            label="Email"
            type="email"
            value={form.email}
            onChange={handleChange('email')}
            error={touched.email ? errors.email : undefined}
            placeholder="john@example.com"
            disabled={loading}
            autoComplete="email"
          />
        </div>

        <div onBlur={handleBlur('password')}>
          <FormInput
            id="register-password"
            label="Password"
            type="password"
            value={form.password}
            onChange={handleChange('password')}
            error={touched.password ? errors.password : undefined}
            placeholder="At least 8 characters with letters & numbers"
            disabled={loading}
            autoComplete="new-password"
          />
        </div>

        <div onBlur={handleBlur('confirmPassword')}>
          <FormInput
            id="register-confirmPassword"
            label="Confirm Password"
            type="password"
            value={form.confirmPassword}
            onChange={handleChange('confirmPassword')}
            error={touched.confirmPassword ? errors.confirmPassword : undefined}
            placeholder="Re-enter your password"
            disabled={loading}
            autoComplete="new-password"
          />
        </div>

        <SubmitButton loading={loading} loadingText="Creating account...">
          Create Account
        </SubmitButton>
      </form>

      <p className="mt-6 text-center text-sm text-gray-500">
        Already have an account?{' '}
        <button
          type="button"
          data-testid="switch-to-login"
          onClick={onSwitchToLogin}
          className="font-semibold text-indigo-600 hover:text-indigo-500 transition-colors"
        >
          Sign in
        </button>
      </p>
    </div>
  );
}

// ============================================================
// LoginPage
// ============================================================

function LoginPage({ onSwitchToRegister }) {
  const { login, loading } = useAuth();

  const [form, setForm] = useState({ login: '', password: '' });
  const [errors, setErrors] = useState({});
  const [touched, setTouched] = useState({});
  const [globalError, setGlobalError] = useState('');

  const handleChange = useCallback(
    (field) => (value) => {
      setForm((prev) => ({ ...prev, [field]: value }));
      if (touched[field]) {
        setErrors((prev) => {
          const next = { ...prev };
          delete next[field];
          return next;
        });
      }
      setGlobalError('');
    },
    [touched],
  );

  const handleBlur = useCallback(
    (field) => () => {
      setTouched((prev) => ({ ...prev, [field]: true }));
      if (!form[field].trim()) {
        setErrors((prev) => ({
          ...prev,
          [field]:
            field === 'login'
              ? 'Username or email is required'
              : 'Password is required',
        }));
      }
    },
    [form],
  );

  const handleSubmit = useCallback(
    async (e) => {
      e.preventDefault();
      if (loading) return;
      setGlobalError('');

      const newErrors = {};
      if (!form.login.trim())
        newErrors.login = 'Username or email is required';
      if (!form.password) newErrors.password = 'Password is required';

      setErrors(newErrors);
      setTouched({ login: true, password: true });

      if (Object.keys(newErrors).length > 0) return;

      try {
        await login(form.login, form.password);
      } catch (err) {
        if (err.name === 'AbortError') return;

        if (err.code === 40101) {
          setGlobalError(
            'Invalid username/email or password. Please try again.',
          );
        } else if (err.code === 42201 && err.data?.errors) {
          const fieldErrors = {};
          err.data.errors.forEach((fe) => {
            fieldErrors[fe.field] = fe.message;
          });
          setErrors(fieldErrors);
        } else {
          setGlobalError(err.message || 'Login failed. Please try again.');
        }
      }
    },
    [form, login, loading],
  );

  return (
    <div data-testid="login-page">
      <div className="mb-8 text-center">
        <h1
          data-testid="page-title"
          className="text-2xl font-bold tracking-tight text-gray-900"
        >
          Welcome back
        </h1>
        <p className="mt-2 text-sm text-gray-500">
          Sign in to your account to continue
        </p>
      </div>

      <Alert
        type="error"
        message={globalError}
        onDismiss={() => setGlobalError('')}
      />

      <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-5">
        <div onBlur={handleBlur('login')}>
          <FormInput
            id="login-field"
            label="Username or Email"
            value={form.login}
            onChange={handleChange('login')}
            error={touched.login ? errors.login : undefined}
            placeholder="Enter your username or email"
            disabled={loading}
            autoComplete="username"
            autoFocus
          />
        </div>

        <div onBlur={handleBlur('password')}>
          <FormInput
            id="login-password"
            label="Password"
            type="password"
            value={form.password}
            onChange={handleChange('password')}
            error={touched.password ? errors.password : undefined}
            placeholder="Enter your password"
            disabled={loading}
            autoComplete="current-password"
          />
        </div>

        <SubmitButton loading={loading} loadingText="Signing in...">
          Sign In
        </SubmitButton>
      </form>

      <p className="mt-6 text-center text-sm text-gray-500">
        Don&apos;t have an account?{' '}
        <button
          type="button"
          data-testid="switch-to-register"
          onClick={onSwitchToRegister}
          className="font-semibold text-indigo-600 hover:text-indigo-500 transition-colors"
        >
          Create one
        </button>
      </p>
    </div>
  );
}

// ============================================================
// Dashboard  —  Post-login view
// ============================================================

function Dashboard() {
  const { user, tokens, logout } = useAuth();

  return (
    <div data-testid="dashboard" className="w-full max-w-2xl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h1
          data-testid="page-title"
          className="text-2xl font-bold tracking-tight text-gray-900"
        >
          Dashboard
        </h1>
        <button
          onClick={logout}
          data-testid="logout-btn"
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 active:bg-gray-100 transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9"
            />
          </svg>
          Sign Out
        </button>
      </div>

      {/* User Card */}
      <div
        data-testid="user-info"
        className="mt-6 rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
      >
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-indigo-100 text-lg font-bold text-indigo-600">
            {user?.username?.charAt(0).toUpperCase() || '?'}
          </div>
          <div>
            <h2 className="text-lg font-semibold text-gray-900">
              {user?.username}
            </h2>
            <p className="text-sm text-gray-500">{user?.email}</p>
          </div>
        </div>

        <dl className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-lg bg-gray-50 px-4 py-3">
            <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
              User ID
            </dt>
            <dd
              data-testid="user-id"
              className="mt-1 text-sm font-mono text-gray-900 break-all"
            >
              {user?.id}
            </dd>
          </div>
        </dl>
      </div>

      {/* Token Card */}
      {tokens && (
        <div
          data-testid="token-info"
          className="mt-4 rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
        >
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
            Token Details
          </h3>
          <dl className="mt-4 space-y-4">
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Access Token
              </dt>
              <dd
                data-testid="access-token"
                className="mt-1 max-h-20 overflow-y-auto rounded-lg bg-gray-50 p-3 font-mono text-xs text-gray-700 break-all"
              >
                {tokens.access_token}
              </dd>
              <dd className="mt-1 text-xs text-gray-400">
                Expires in {tokens.access_expires_in}s (
                {Math.floor(tokens.access_expires_in / 60)} min)
              </dd>
            </div>

            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Refresh Token
              </dt>
              <dd
                data-testid="refresh-token"
                className="mt-1 max-h-20 overflow-y-auto rounded-lg bg-gray-50 p-3 font-mono text-xs text-gray-700 break-all"
              >
                {tokens.refresh_token}
              </dd>
              <dd className="mt-1 text-xs text-gray-400">
                Expires in {tokens.refresh_expires_in}s (
                {Math.floor(tokens.refresh_expires_in / 3600)} hours)
              </dd>
            </div>

            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Token Type
              </dt>
              <dd className="mt-1 text-sm text-gray-900">
                {tokens.token_type}
              </dd>
            </div>
          </dl>
        </div>
      )}

      {/* Info notice */}
      <div className="mt-4 rounded-xl border border-blue-100 bg-blue-50 p-4">
        <div className="flex gap-3">
          <svg
            className="mt-0.5 h-5 w-5 shrink-0 text-blue-500"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z"
            />
          </svg>
          <div className="text-sm text-blue-700">
            <p className="font-medium">Auto-refresh active</p>
            <p className="mt-0.5 text-blue-600">
              Your access token will be automatically refreshed 1 minute before
              expiry. If the refresh token becomes invalid, you will be signed
              out automatically.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// AuthUI  —  Main entry component
// ============================================================

function AuthUI() {
  const [page, setPage] = useState('login');
  const { isAuthenticated } = useAuth();

  // When authenticated, always show dashboard regardless of page state
  if (isAuthenticated) {
    return <Dashboard />;
  }

  return (
    <div
      className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-12 sm:px-6 lg:px-8"
      data-testid="auth-container"
    >
      <div className="w-full max-w-md">
        {/* Card */}
        <div className="rounded-2xl border border-gray-200 bg-white px-6 py-8 shadow-lg sm:px-10 sm:py-10">
          {page === 'login' ? (
            <LoginPage
              key="login"
              onSwitchToRegister={() => setPage('register')}
            />
          ) : (
            <RegisterPage
              key="register"
              onSwitchToLogin={() => setPage('login')}
            />
          )}
        </div>

        {/* Footer */}
        <p className="mt-6 text-center text-xs text-gray-400">
          Secured with JWT dual-token authentication
        </p>
      </div>
    </div>
  );
}

// ============================================================
// ErrorBoundary  —  Catches render errors in child components
// ============================================================

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[ErrorBoundary] Uncaught error:', error, errorInfo);
    this.setState({ errorInfo });
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
  };

  render() {
    if (this.state.hasError) {
      const { error, errorInfo } = this.state;
      return (
        <div
          data-testid="error-boundary"
          className="flex min-h-screen items-center justify-center bg-gray-50 px-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white px-6 py-8 shadow-lg sm:px-10 sm:py-10">
            {/* Warning icon */}
            <div className="flex justify-center">
              <svg
                className="h-12 w-12 text-red-500"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"
                />
              </svg>
            </div>

            <h2 className="mt-4 text-center text-xl font-bold text-gray-900">
              Something went wrong
            </h2>
            <p className="mt-2 text-center text-sm text-gray-500">
              An unexpected error occurred. Please try again.
            </p>

            {/* Collapsible error details */}
            <details className="mt-4 rounded-lg bg-red-50 p-3">
              <summary className="cursor-pointer text-sm font-medium text-red-700">
                Error details
              </summary>
              <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-red-600">
                {error && error.toString()}
                {errorInfo && errorInfo.componentStack}
              </pre>
            </details>

            {/* Retry button — same style as SubmitButton */}
            <button
              type="button"
              data-testid="error-retry-btn"
              onClick={this.handleRetry}
              className={[
                'mt-6 flex w-full items-center justify-center rounded-lg px-4 py-2.5',
                'text-sm font-semibold text-white shadow-sm transition-all duration-150',
                'focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2',
                'bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700',
              ].join(' ')}
            >
              Retry
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

// ============================================================
// App  —  Root with Provider
// ============================================================

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AuthUI />
      </AuthProvider>
    </ErrorBoundary>
  );
}
