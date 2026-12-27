import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiRequestError,
  getCart,
  getOrders,
  getProfile,
  getStoredToken,
  logout,
  setOnUnauthorizedHandler,
  setStoredToken,
} from './api';
import { AuthView } from './components/AuthView';
import { CartAndOrdersPanel } from './components/CartAndOrdersPanel';
import { ChatPanel } from './components/ChatPanel';
import { ProfilePanel } from './components/ProfilePanel';
import type { AuthResponse, CartView, OrderSummary, PublicUser } from './types';

export default function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);
  const [mobileTab, setMobileTab] = useState<'chat' | 'cart'>('chat');
  const closeProfile = useCallback(() => setProfileOpen(false), []);

  const [cart, setCart] = useState<CartView | null>(null);
  const [cartLoading, setCartLoading] = useState(false);

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState<string | null>(null);

  const clearSession = useCallback((notice: string | null = null) => {
    setStoredToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
    setProfileOpen(false);
    setAuthNotice(notice);
  }, []);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      clearSession('Your session expired. Please log in again.');
    });
    return () => setOnUnauthorizedHandler(null);
  }, [clearSession]);

  const loadCartAndOrders = useCallback(async () => {
    setCartLoading(true);
    setOrdersLoading(true);
    setOrdersError(null);

    try {
      const [cartRes, ordersRes] = await Promise.all([getCart(), getOrders()]);
      setCart(cartRes.cart);
      setOrders(ordersRes.orders);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        return;
      }
      setOrdersError(
        err instanceof ApiRequestError
          ? err.message
          : 'Could not load cart and orders.',
      );
    } finally {
      setCartLoading(false);
      setOrdersLoading(false);
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    setOrdersLoading(true);
    setOrdersError(null);
    try {
      const ordersRes = await getOrders();
      setOrders(ordersRes.orders);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        return;
      }
      setOrdersError(
        err instanceof ApiRequestError
          ? err.message
          : 'Could not refresh orders.',
      );
    } finally {
      setOrdersLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function bootstrap() {
      const token = getStoredToken();
      if (!token) {
        if (active) setBootstrapping(false);
        return;
      }
      try {
        const res = await getProfile();
        if (!active) return;
        setUser(res.user);
      } catch {
        if (!active) return;
        setStoredToken(null);
      } finally {
        if (active) setBootstrapping(false);
      }
    }
    void bootstrap();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (user) {
      void loadCartAndOrders();
    }
  }, [user?.id, loadCartAndOrders]);

  function handleAuthenticated(auth: AuthResponse) {
    setStoredToken(auth.token);
    setAuthNotice(null);
    setUser(auth.user);
  }

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // Token may already be expired/revoked
    } finally {
      clearSession(null);
    }
  }

  if (bootstrapping) {
    return (
      <div className="loading-screen" role="status" aria-live="polite">
        Loading Twiggy Genie…
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        initialError={authNotice}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const cartItemCount =
    cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        inert={profileOpen || undefined}
      >
        Skip to main content
      </a>

      <header
        className="app-header"
        role="banner"
        inert={profileOpen || undefined}
      >
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            T
          </span>
          <div className="brand-text">
            <h1 className="brand-title">Twiggy Genie</h1>
            <span className="brand-subtitle">
              Dietary-safe ordering with live MCP tool traces
            </span>
          </div>
        </div>

        <div className="header-actions">
          <div className="user-meta-pills" aria-label="Active profile summary">
            <span className="badge badge-neutral">{user.city}</span>
            <span className="badge badge-accent">{user.diet}</span>
            {user.default_budget !== null && (
              <span className="badge badge-neutral">
                ₹{user.default_budget} budget
              </span>
            )}
          </div>

          <button
            ref={profileTriggerRef}
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setProfileOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={profileOpen}
          >
            Profile
          </button>
        </div>
      </header>

      <nav
        className="mobile-tabs"
        aria-label="Workspace view"
        inert={profileOpen || undefined}
      >
        <button
          type="button"
          aria-pressed={mobileTab === 'chat'}
          className="mobile-tab"
          onClick={() => setMobileTab('chat')}
        >
          Chat
        </button>
        <button
          type="button"
          aria-pressed={mobileTab === 'cart'}
          className="mobile-tab"
          onClick={() => setMobileTab('cart')}
        >
          Cart &amp; Orders
          {cartItemCount > 0 && (
            <span className="badge badge-accent">{cartItemCount}</span>
          )}
        </button>
      </nav>

      <main
        id="main-content"
        className="workspace"
        inert={profileOpen || undefined}
      >
        <div
          className={`workspace-pane ${
            mobileTab !== 'chat' ? 'is-hidden-mobile' : ''
          }`}
        >
          <ChatPanel
            user={user}
            onCartUpdate={setCart}
            onOrderActivity={() => void refreshOrders()}
          />
        </div>

        <div
          className={`workspace-pane ${
            mobileTab !== 'cart' ? 'is-hidden-mobile' : ''
          }`}
        >
          <CartAndOrdersPanel
            cart={cart}
            cartLoading={cartLoading}
            orders={orders}
            ordersLoading={ordersLoading}
            ordersError={ordersError}
            onCartChange={setCart}
            onRefreshOrders={refreshOrders}
            onOrderCancelled={refreshOrders}
          />
        </div>
      </main>

      {profileOpen && (
        <ProfilePanel
          user={user}
          onClose={closeProfile}
          onUpdated={(updated) => {
            const cityChanged = updated.city !== user.city;
            setUser(updated);
            if (cityChanged) {
              void refreshCart();
            }
          }}
          onLogout={handleLogout}
          returnFocusRef={profileTriggerRef}
        />
      )}
    </div>
  );
}
