import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { Eye, EyeOff, LogIn } from 'lucide-react';
import { useAuth } from '../auth';
import { ApiError, errorMessage } from '../lib/api';
import { Brand } from '../components/ui';

export default function Login() {
  const { authed, login, expired } = useAuth();
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const loc = useLocation();
  const from = (loc.state as { from?: string } | null)?.from ?? '/';

  useEffect(() => {
    document.title = 'Sign in | boxset';
  }, []);

  if (authed) return <Navigate to={from} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Type the dashboard password first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "That password didn't work. Check caps lock and try again." : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <div className="login-card">
        <div className="fascia">
          <Brand />
          <h1>Your media box, looked after.</h1>
          <p className="fascia-sub">Sign in with the password you chose when you ran the install script.</p>
        </div>
        <form onSubmit={submit} noValidate>
          {expired && !error && (
            <p className="notice info small" role="status">
              You were signed out. Sign in again to carry on.
            </p>
          )}
          <div className="field">
            <label htmlFor="pw">Dashboard password</label>
            <div style={{ position: 'relative' }}>
              <input
                id="pw"
                className="input"
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={!!error}
                aria-describedby={error ? 'pw-err' : undefined}
                style={{ paddingRight: 48 }}
              />
              <button
                type="button"
                className="btn ghost sm icon"
                style={{ position: 'absolute', right: 5, top: 5 }}
                onClick={() => setShow((s) => !s)}
                aria-label={show ? 'Hide password' : 'Show password'}
                aria-pressed={show}
              >
                {show ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </button>
            </div>
            {error && (
              <p id="pw-err" className="small" style={{ color: 'var(--bad)' }} role="alert">
                {error}
              </p>
            )}
          </div>
          <button className="btn primary" type="submit" disabled={busy}>
            <LogIn aria-hidden="true" />
            {busy ? 'Signing in' : 'Sign in'}
          </button>
          <p className="small faint">
            Forgotten it? It can be reset on the PC itself, so ask whoever set the box up.
          </p>
        </form>
      </div>
    </main>
  );
}
