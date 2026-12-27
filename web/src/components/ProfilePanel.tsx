import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { ApiRequestError, updateProfile } from '../api';
import {
  CITIES,
  COMMON_ALLERGENS,
  DIETS,
  type City,
  type Diet,
  type PublicUser,
} from '../types';

interface ProfilePanelProps {
  user: PublicUser;
  onClose: () => void;
  onUpdated: (user: PublicUser) => void;
  onLogout: () => Promise<void>;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

const DIET_LABELS: Record<Diet, string> = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-vegetarian',
};

export function ProfilePanel({
  user,
  onClose,
  onUpdated,
  onLogout,
  returnFocusRef,
}: ProfilePanelProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const [city, setCity] = useState<City>(user.city);
  const [address, setAddress] = useState(user.address ?? '');
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [customAllergen, setCustomAllergen] = useState('');
  const [defaultBudget, setDefaultBudget] = useState(
    user.default_budget !== null ? String(user.default_budget) : '',
  );
  const [saving, setSaving] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    function getFocusableElements(): HTMLElement[] {
      const dialog = dialogRef.current;
      if (!dialog) return [];
      const selector =
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      return Array.from(dialog.querySelectorAll<HTMLElement>(selector)).filter(
        (el) => el.tabIndex !== -1,
      );
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;

      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = getFocusableElements();
      if (focusable.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const trigger = returnFocusRef?.current;
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      } else if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    };
  }, [returnFocusRef]);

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

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const parsedBudget =
      defaultBudget.trim() === '' ? null : Number(defaultBudget.trim());
    if (
      parsedBudget !== null &&
      (!Number.isInteger(parsedBudget) || parsedBudget <= 0)
    ) {
      setError('Default budget must be a positive whole number in ₹.');
      return;
    }

    setSaving(true);
    try {
      const result = await updateProfile({
        city,
        address: address.trim() === '' ? null : address.trim(),
        diet,
        allergens,
        default_budget: parsedBudget,
      });
      onUpdated(result.user);
      setAllergens(result.user.allergens);
      setSuccess('Profile saved. Guardrails updated immediately.');
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
      } else {
        setError('Could not update profile.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleLogoutClick() {
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  }

  const extraAllergens = allergens.filter(
    (a) => !(COMMON_ALLERGENS as readonly string[]).includes(a),
  );

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        id="profile-dialog"
        className="dialog-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-dialog-title"
        tabIndex={-1}
      >
        <div className="dialog-header">
          <h2 id="profile-dialog-title">Profile &amp; Guardrails</h2>
          <button
            ref={closeRef}
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            aria-label="Close profile settings"
          >
            ✕
          </button>
        </div>

        <form className="dialog-body" onSubmit={handleSave}>
          {user.email && (
            <div className="field-hint">Signed in as {user.email}</div>
          )}

          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          {success && (
            <div className="alert alert-success" role="status" aria-live="polite">
              {success}
            </div>
          )}

          <div className="field-row field-row-2">
            <div className="field">
              <label className="field-label" htmlFor="profile-city">
                City
              </label>
              <select
                id="profile-city"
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
              <label className="field-label" htmlFor="profile-diet">
                Diet
              </label>
              <select
                id="profile-diet"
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
              <label className="field-label" htmlFor="profile-address">
                Delivery address
              </label>
              <input
                id="profile-address"
                className="input"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Street, area, landmark"
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="profile-budget">
                Default budget (₹)
              </label>
              <input
                id="profile-budget"
                className="input"
                type="number"
                min={1}
                step={1}
                value={defaultBudget}
                onChange={(e) => setDefaultBudget(e.target.value)}
                placeholder="No limit"
              />
            </div>
          </div>

          <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field-label" style={{ marginBottom: '0.35rem' }}>
              Blocked allergens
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
              <label htmlFor="profile-custom-allergen" className="sr-only">
                Add custom allergen
              </label>
              <input
                id="profile-custom-allergen"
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
                placeholder="Add allergen (e.g. peanuts)"
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={addCustomAllergen}
              >
                Add
              </button>
            </div>
            <span className="field-hint">
              Changing city, diet, or allergens invalidates pending order confirmations.
            </span>
          </fieldset>

          <div className="dialog-footer">
            <button
              type="button"
              className="btn btn-danger"
              onClick={handleLogoutClick}
              disabled={loggingOut}
            >
              {loggingOut ? 'Logging out…' : 'Log Out'}
            </button>

            <div className="dialog-footer-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving}
              >
                {saving ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
