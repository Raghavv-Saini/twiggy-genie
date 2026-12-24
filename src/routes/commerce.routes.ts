import { Router, type Request } from 'express';
import { AppError, ok } from '../contracts/errors.js';
import {
  dishIdParamSchema,
  menuQuerySchema,
  orderIdParamSchema,
  restaurantIdParamSchema,
  restaurantSearchQuerySchema,
  updateCartItemBodySchema,
} from '../contracts/schemas.js';
import type { UserRow } from '../contracts/types.js';
import { authMiddleware } from '../middleware/auth.js';
import { zodErrorToAppError } from '../services/auth.service.js';
import {
  addToCart,
  removeFromCart,
  updateCartItem,
  viewCart,
} from '../services/cart.service.js';
import { getMenu, searchRestaurants } from '../services/catalogue.service.js';
import {
  cancelOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from '../services/order.service.js';

function requireUser(req: Request): UserRow {
  if (!req.user) {
    throw new AppError('UNAUTHORIZED', 'Authentication required.');
  }
  return req.user;
}

export function createCommerceRouter(): Router {
  const router = Router();

  router.get('/api/restaurants', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const parsedQuery = restaurantSearchQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      throw zodErrorToAppError(parsedQuery.error);
    }
    const data = await searchRestaurants(user, parsedQuery.data);
    res.status(200).json(ok(data));
  });

  router.get('/api/restaurants/:id/menu', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const parsedParams = restaurantIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw zodErrorToAppError(parsedParams.error);
    }
    const parsedQuery = menuQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      throw zodErrorToAppError(parsedQuery.error);
    }
    const data = await getMenu(user, {
      restaurant_id: parsedParams.data.id,
      ...parsedQuery.data,
    });
    res.status(200).json(ok(data));
  });

  router.get('/api/cart', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const data = await viewCart(user);
    res.status(200).json(ok(data));
  });

  router.post('/api/cart/items', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const data = await addToCart(user, req.body);
    res.status(201).json(ok(data));
  });

  router.patch('/api/cart/items/:dishId', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const parsedParams = dishIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw zodErrorToAppError(parsedParams.error);
    }
    const parsedBody = updateCartItemBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      throw zodErrorToAppError(parsedBody.error);
    }
    const data = await updateCartItem(user, {
      dish_id: parsedParams.data.dishId,
      quantity: parsedBody.data.quantity,
    });
    res.status(200).json(ok(data));
  });

  router.delete('/api/cart/items/:dishId', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const parsedParams = dishIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw zodErrorToAppError(parsedParams.error);
    }
    const data = await removeFromCart(user, {
      dish_id: parsedParams.data.dishId,
    });
    res.status(200).json(ok(data));
  });

  router.post('/api/orders/preview', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const data = await previewOrder(user);
    res.status(200).json(ok(data));
  });

  router.post('/api/orders', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const data = await placeOrder(user, req.body);
    res.status(201).json(ok(data));
  });

  router.get('/api/orders', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const data = await listOrders(user);
    res.status(200).json(ok(data));
  });

  router.get('/api/orders/:id', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const parsedParams = orderIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw zodErrorToAppError(parsedParams.error);
    }
    const data = await trackOrder(user, { order_id: parsedParams.data.id });
    res.status(200).json(ok(data));
  });

  router.post('/api/orders/:id/cancel', authMiddleware, async (req, res) => {
    const user = requireUser(req);
    const parsedParams = orderIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      throw zodErrorToAppError(parsedParams.error);
    }
    const data = await cancelOrder(user, { order_id: parsedParams.data.id });
    res.status(200).json(ok(data));
  });

  return router;
}
