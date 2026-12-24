import { useState, type FormEvent } from 'react';
import { ApiRequestError, login, signup } from '../api';
import {
  CITIES,
  COMMON_ALLERGENS,
  DIETS,
  type AuthResponse,
  type City,
  type Diet,
} from '../types';

interface AuthViewProps {
  initialError?: string | null;
  onAuthenticated: (auth: AuthResponse) => void;
}

const DIET_LABELS: Record<Diet, string> = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-vegetarian',
};

export function AuthView({ initialError = null, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState<City>('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [customAllergen, setCustomAllergen] = useState('');
  const [defaultBudget, setDefaultBudget] = useState('500');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  }

  function addCustomAllergen() {
    const trimmed = customAllergen.trim().toLowerCase();
    if (!trimmed) return;
    if (!allergens.includes(trimmed)) {
      setAllergens((prev) => [...prev, trimmed]);
    }
    setCustomAllergen('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    const parsedBudget =
      defaultBudget.trim() === '' ? null : Number(defaultBudget.trim());
    if (
      mode === 'signup' &&
      parsedBudget !== null &&
      (!Number.isInteger(parsedBudget) || parsedBudget <= 0)
    ) {
      setError('Default budget must be a positive whole number in ₹.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        const result = await login({ email: email.trim(), password });
        onAuthenticated(result);
      } else {
        const result = await signup({
          email: email.trim(),
          password,
          city,
          ...(address.trim() ? { address: address.trim() } : {}),
          diet,
          allergens,
          default_budget: parsedBudget,
        });
        onAuthenticated(result);
      }
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
      } else {
        setError('Unable to reach server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const extraAllergens = allergens.filter(
    (a) => !(COMMON_ALLERGENS as readonly string[]).includes(a),
  );

  return (
    <main className="auth-page" id="main-content">
      <section className="auth-card" aria-labelledby="auth-heading">
        <div className="auth-header">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              T
            </span>
            <span className="brand-title">Twiggy Genie</span>
          </div>
          <h1 id="auth-heading">
            {mode === 'login' ? 'Welcome back' : 'Create your food profile'}
          </h1>
          <p>
            Dietary-safe ordering with live tool-call transparency and MCP-enforced
            guardrails.
          </p>
        </div>

        <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            id="tab-login"
            aria-selected={mode === 'login'}
            aria-controls="auth-form-panel"
            className="auth-tab"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Log In
          </button>
          <button
            type="button"
            role="tab"
            id="tab-signup"
            aria-selected={mode === 'signup'}
            aria-controls="auth-form-panel"
            className="auth-tab"
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
          >
            Sign Up
          </button>
        </div>

        <form
          id="auth-form-panel"
          role="tabpanel"
          aria-labelledby={mode === 'login' ? 'tab-login' : 'tab-signup'}
          className="auth-form"
          onSubmit={handleSubmit}
        >
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor="auth-email">
              Email
            </label>
            <input
              id="auth-email"
              className="input"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="auth-password">
              Password
            </label>
            <input
              id="auth-password"
              className="input"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={mode === 'signup' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
            />
          </div>

          {mode === 'signup' && (
            <>
              <div className="field-row field-row-2">
                <div className="field">
                  <label className="field-label" htmlFor="auth-city">
                    City
                  </label>
                  <select
                    id="auth-city"
                    className="select"
                    value={city}
                    onChange={(e) => setCity(e.target.value as City)}
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="auth-diet">
                    Diet
                  </label>
                  <select
                    id="auth-diet"
                    className="select"
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as Diet)}
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {DIET_LABELS[d]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field-row field-row-2">
                <div className="field">
                  <label className="field-label" htmlFor="auth-address">
                    Delivery address
                  </label>
                  <input
                    id="auth-address"
                    className="input"
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Indiranagar, 12th Main"
                  />
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="auth-budget">
                    Default budget (₹)
                  </label>
                  <input
                    id="auth-budget"
                    className="input"
                    type="number"
                    min={1}
                    step={1}
                    value={defaultBudget}
                    onChange={(e) => setDefaultBudget(e.target.value)}
                    placeholder="500"
                  />
                </div>
              </div>

              <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="field-label" style={{ marginBottom: '0.35rem' }}>
                  Allergens to block
                </legend>
                <div className="chip-group">
                  {COMMON_ALLERGENS.map((item) => {
                    const active = allergens.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        className="chip"
                        aria-pressed={active}
                        onClick={() => toggleAllergen(item)}
                      >
                        {item.replace('_', ' ')}
                      </button>
                    );
                  })}
                  {extraAllergens.map((item) => (
                    <button
                      key={item}
                      type="button"
                      className="chip"
                      aria-pressed="true"
                      onClick={() => toggleAllergen(item)}
                    >
                      {item} ×
                    </button>
                  ))}
                </div>
                <div className="custom-allergen-row">
                  <label htmlFor="auth-custom-allergen" className="sr-only">
                    Add custom allergen
                  </label>
                  <input
                    id="auth-custom-allergen"
                    className="input"
                    type="text"
                    value={customAllergen}
                    onChange={(e) => setCustomAllergen(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustomAllergen();
                      }
                    }}
                    placeholder="Other allergen (e.g. sesame)"
                  />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={addCustomAllergen}
                  >
                    Add
                  </button>
                </div>
              </fieldset>
            </>
          )}

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? mode === 'login'
                ? 'Logging in…'
                : 'Creating account…'
              : mode === 'login'
                ? 'Log In'
                : 'Create Account'}
          </button>
        </form>
      </section>
    </main>
  );
}
