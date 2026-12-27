import { useState } from 'react';
import {
  ApiRequestError,
  cancelOrder,
  removeCartItem,
  updateCartItemQuantity,
} from '../api';
import type { CartView, OrderStatus, OrderSummary } from '../types';

interface CartAndOrdersPanelProps {
  cart: CartView | null;
  cartLoading: boolean;
  orders: OrderSummary[];
  ordersLoading: boolean;
  ordersError: string | null;
  onCartChange: (cart: CartView | null) => void;
  onRefreshOrders: () => Promise<void>;
  onOrderCancelled: () => Promise<void>;
}

const STATUS_BADGE_CLASS: Record<OrderStatus, string> = {
  PLACED: 'badge-info',
  ACCEPTED: 'badge-info',
  PREPARING: 'badge-warn',
  OUT_FOR_DELIVERY: 'badge-accent',
  DELIVERED: 'badge-ok',
  CANCELLED: 'badge-err',
};

const STATUS_LABEL: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

function formatCurrency(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function CartAndOrdersPanel({
  cart,
  cartLoading,
  orders,
  ordersLoading,
  ordersError,
  onCartChange,
  onRefreshOrders,
  onOrderCancelled,
}: CartAndOrdersPanelProps) {
  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [cartError, setCartError] = useState<string | null>(null);
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleSetQuantity(dishId: string, nextQty: number) {
    setCartError(null);
    setBusyDishId(dishId);
    try {
      if (nextQty <= 0) {
        const result = await removeCartItem(dishId);
        onCartChange(result.cart);
      } else {
        const result = await updateCartItemQuantity(dishId, nextQty);
        onCartChange(result.cart);
      }
    } catch (err) {
      setCartError(
        err instanceof ApiRequestError
          ? err.message
          : 'Could not update cart item.',
      );
    } finally {
      setBusyDishId(null);
    }
  }

  async function handleRemove(dishId: string) {
    setCartError(null);
    setBusyDishId(dishId);
    try {
      const result = await removeCartItem(dishId);
      onCartChange(result.cart);
    } catch (err) {
      setCartError(
        err instanceof ApiRequestError
          ? err.message
          : 'Could not remove item from cart.',
      );
    } finally {
      setBusyDishId(null);
    }
  }

  async function handleCancel(orderId: string) {
    setActionError(null);
    setCancellingOrderId(orderId);
    try {
      await cancelOrder(orderId);
      await onOrderCancelled();
    } catch (err) {
      setActionError(
        err instanceof ApiRequestError
          ? err.message
          : 'Could not cancel this order.',
      );
    } finally {
      setCancellingOrderId(null);
    }
  }

  return (
    <aside className="sidebar-panel" aria-label="Cart and orders">
      {/* Live Cart */}
      <section className="panel-section" aria-labelledby="cart-heading">
        <div className="panel-section-head">
          <h2 id="cart-heading">Live Cart</h2>
          {cart && (
            <span className="badge badge-accent">
              {cart.items.reduce((sum, item) => sum + item.quantity, 0)} items
            </span>
          )}
        </div>

        {cartError && (
          <div className="alert alert-error" role="alert">
            {cartError}
          </div>
        )}

        <div aria-live="polite" aria-relevant="additions text">
          {cartLoading ? (
            <div className="skeleton" role="status" aria-label="Loading cart" />
          ) : !cart || cart.items.length === 0 ? (
            <div className="empty-box" role="status">
              <p>Your cart is empty.</p>
              <span className="field-hint">
                Ask Genie to find dishes and build your order.
              </span>
            </div>
          ) : (
            <div className="cart-card">
              <div className="cart-restaurant">
                <span className="cart-restaurant-name">
                  {cart.restaurant_name}
                </span>
                <span className="badge badge-neutral">
                  ~{cart.eta_minutes} min
                </span>
              </div>

              <ul className="cart-list" aria-label="Cart items">
                {cart.items.map((item) => {
                  const busy = busyDishId === item.dish_id;
                  return (
                    <li key={item.dish_id} className="cart-item">
                      <div className="cart-item-top">
                        <span className="cart-item-name">{item.name}</span>
                        <span className="cart-item-price">
                          {formatCurrency(item.line_total)}
                        </span>
                      </div>

                      <div className="cart-item-controls">
                        <div
                          className="qty-stepper"
                          role="group"
                          aria-label={`Quantity for ${item.name}`}
                        >
                          <button
                            type="button"
                            aria-label={`Decrease quantity of ${item.name}`}
                            disabled={busy}
                            onClick={() =>
                              void handleSetQuantity(
                                item.dish_id,
                                item.quantity - 1,
                              )
                            }
                          >
                            −
                          </button>
                          <span className="qty-value" aria-live="polite">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            aria-label={`Increase quantity of ${item.name}`}
                            disabled={busy}
                            onClick={() =>
                              void handleSetQuantity(
                                item.dish_id,
                                item.quantity + 1,
                              )
                            }
                          >
                            +
                          </button>
                        </div>

                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busy}
                          aria-label={`Remove ${item.name} from cart`}
                          onClick={() => void handleRemove(item.dish_id)}
                        >
                          Remove
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>

              <div className="cart-summary">
                <div className="cart-total-row">
                  <span>Total</span>
                  <span>{formatCurrency(cart.total_price)}</span>
                </div>
                <p className="cart-hint">
                  To place this order, ask Genie to preview and then confirm with
                  &ldquo;yes&rdquo;.
                </p>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Orders */}
      <section className="panel-section" aria-labelledby="orders-heading">
        <div className="panel-section-head">
          <h2 id="orders-heading">Orders</h2>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void onRefreshOrders()}
            disabled={ordersLoading}
          >
            {ordersLoading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {(ordersError || actionError) && (
          <div className="alert alert-error" role="alert">
            {actionError ?? ordersError}
          </div>
        )}

        <div aria-live="polite">
          {ordersLoading && orders.length === 0 ? (
            <div className="skeleton" role="status" aria-label="Loading orders" />
          ) : orders.length === 0 ? (
            <div className="empty-box" role="status">
              <p>No orders placed yet.</p>
              <span className="field-hint">
                Confirmed orders and live status updates will appear here.
              </span>
            </div>
          ) : (
            <ul className="orders-list" aria-label="Order history">
              {orders.map((order) => {
                const canCancel =
                  order.status === 'PLACED' || order.status === 'ACCEPTED';
                const cancelling = cancellingOrderId === order.order_id;
                const itemCount = order.items.reduce(
                  (sum, item) => sum + item.quantity,
                  0,
                );

                return (
                  <li key={order.order_id} className="order-card">
                    <div className="order-card-head">
                      <div>
                        <div className="order-restaurant">
                          {order.restaurant_name}
                        </div>
                        <div className="order-id">
                          #{order.order_id.slice(0, 8)}
                        </div>
                      </div>
                      <span
                        className={`badge ${STATUS_BADGE_CLASS[order.status]}`}
                      >
                        {STATUS_LABEL[order.status]}
                      </span>
                    </div>

                    <div className="order-items">
                      {order.items
                        .map((item) => `${item.quantity}× ${item.name}`)
                        .join(', ')}
                    </div>

                    <div className="order-card-foot">
                      <div className="order-meta">
                        <strong>{formatCurrency(order.total_price)}</strong> ·{' '}
                        {itemCount} {itemCount === 1 ? 'item' : 'items'} · ETA{' '}
                        {order.eta_minutes}m
                      </div>

                      {canCancel && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={cancelling}
                          aria-label={`Cancel order from ${order.restaurant_name}`}
                          onClick={() => void handleCancel(order.order_id)}
                        >
                          {cancelling ? 'Cancelling…' : 'Cancel'}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </aside>
  );
}
