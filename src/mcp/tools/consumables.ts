/** Tools for `routes/consumables.ts` and `routes/credit-coupons.ts`: credits. */
import { z } from 'zod';
import type { ToolSpec } from '@sudobility/mcp_service';
import { entityTool } from './helpers';

const pageInput = {
  limit: z.number().int().min(1).max(200).optional().describe('Rows per page, 1-200. Default 50.'),
  offset: z.number().int().min(0).optional().describe('Rows to skip. Default 0.'),
};

const NO_API_KEYS = 'Requires sign-in; not available to entity API keys.';

export const consumableTools: ToolSpec[] = [
  {
    name: 'list_credit_products',
    description:
      'List the credit packs on sale. Returns [{ productId, credits }]: how many credits each store product grants. Prices come from the store, not from here. Public.',
    // Mounted twice: the catalog is also served under /public.
    route: ['GET /api/v1/consumables/products', 'GET /api/v1/public/consumables/products'],
  },
  {
    name: 'get_credit_offerings',
    description:
      'The same credit catalog in the shape the apps’ purchase screen reads. Returns { products: [{ productId, credits }] }. Public.',
    // Mounted twice: the shared client fetches the /public path.
    route: ['GET /api/v1/public/consumables/offerings', 'GET /api/v1/consumables/offerings'],
  },
  entityTool({
    name: 'get_credit_balance',
    description:
      'Get the workspace’s credit balance. Returns the balance record (balance, initial_credits). A new workspace is granted its free credits on the first read. ' +
      'Check this before generate_images or generate_sheet. ' +
      NO_API_KEYS,
    route: 'GET /api/v1/consumables/balance',
  }),
  entityTool({
    name: 'list_credit_purchases',
    description:
      'List the workspace’s credit top-ups (purchases, coupons and grants), most recent first. ' + NO_API_KEYS,
    route: 'GET /api/v1/consumables/purchases',
    input: { ...pageInput },
  }),
  entityTool({
    name: 'list_credit_usages',
    description:
      'List what the workspace spent credits on, most recent first. ' + NO_API_KEYS,
    route: 'GET /api/v1/consumables/usages',
    input: { ...pageInput },
  }),
  entityTool({
    name: 'confirm_credit_purchase',
    description:
      'Credit the workspace for a store purchase the signed-in user already made. The transaction is verified with RevenueCat for that user, and the credit amount comes from ' +
      'the product, not from the request. Idempotent per transaction. Returns the new balance. This cannot buy anything: the payment happens in the app’s store checkout. ' +
      NO_API_KEYS,
    route: 'POST /api/v1/consumables/purchase',
    input: {
      product_id: z.string().describe('Store product id, from list_credit_products.'),
      transaction_ref_id: z.string().describe('The store transaction id RevenueCat reported for the purchase.'),
      price_cents: z.number().optional().describe('Price paid, in cents, for the purchase record. Default 0.'),
      currency: z.string().optional().describe('ISO currency code of the price. Default "USD".'),
    },
  }),
  entityTool({
    name: 'dev_topup_credits',
    description:
      'Development only: grant free credits to the workspace. Returns the new balance. Answers 403 in production unless the server runs in test mode. ' +
      NO_API_KEYS,
    route: 'POST /api/v1/consumables/dev-topup',
    input: {
      credits: z.number().optional().describe('Credits to grant, clamped to 1-1000. Default 100.'),
    },
  }),
  {
    name: 'create_credit_coupon',
    description:
      'Site admins only: issue a coupon code worth credits. Returns { code } (8 characters). Each workspace can redeem a code once; a code limited to an email ' +
      'can only be redeemed by that account. Coupons cannot be revoked or edited afterwards.',
    route: 'POST /api/v1/consumables/coupons',
    input: {
      credits: z.number().int().min(1).max(10_000_000).describe('Credits the coupon grants, 1-10,000,000.'),
      expires_at: z.string().describe('When the coupon stops working: an ISO 8601 datetime in the future.'),
      email: z.string().optional().describe('Limit redemption to the account with this email address. Omit for anyone.'),
    },
  },
  {
    name: 'list_credit_coupons',
    description:
      'Site admins only: list the 500 most recent coupons with their redemptions. Returns [{ code, credits, expiresAt, email, createdAt, entityId, redeemedByUserId, redeemedAt }]; ' +
      'a coupon redeemed by several workspaces appears once per redemption.',
    route: 'GET /api/v1/consumables/coupons/history',
  },
  entityTool({
    name: 'redeem_credit_coupon',
    description:
      'Redeem a coupon code, adding its credits to the workspace. Returns { balance, credits, entityId }. Cannot be undone; a workspace can redeem a given code once. ' +
      'Fails with 400 when the code is unknown, expired, assigned to another email, or already redeemed here. ' +
      NO_API_KEYS,
    route: 'POST /api/v1/consumables/redeem-coupon',
    input: {
      code: z.string().describe('The 8-character coupon code (letters and digits; case does not matter).'),
    },
  }),
];
