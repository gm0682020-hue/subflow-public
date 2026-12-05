import { z } from 'zod';

/**
 * Zod schemas for SolidLayer Management API responses.
 */

export const solidlayerPlanParamsSchema = z.object({
  services: z.array(z.number().int().positive()).default([]),
  on_hold_timeout_days: z.number().int().min(1).max(365).optional(),
  expiry_grace_days: z.number().int().min(0).max(365).optional(),
  limited_grace_days: z.number().int().min(0).max(365).optional(),
  allowCustomUsername: z.boolean().default(true),
});
export type SolidLayerPlanParams = z.infer<typeof solidlayerPlanParamsSchema>;

export const adminResponseSchema = z.object({
  id: z.number().int().nullish(),
  username: z.string(),
  role: z.string().nullish(),
  enabled: z.boolean().nullish(),
  all_services: z.boolean().nullish(),
  current_usage: z.number().int().nullish(),
  usage_limit: z.number().int().nullish(),
  user_count: z.number().int().nullish(),
  user_limit: z.number().int().nullish(),
  subscription_count: z.number().int().nullish(),
  subscription_prefix: z.string().nullish(),
  subscription_tag: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type SolidLayerAdminResponse = z.infer<typeof adminResponseSchema>;

export const serviceNodeResponseSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  link_hashes: z.array(z.string()).nullish(),
});

export const serviceResponseSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  admin_ids: z.array(z.number().int()).nullish(),
  auto_node_ids: z.array(z.number().int()).nullish(),
  nodes: z.array(serviceNodeResponseSchema).nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type SolidLayerServiceResponse = z.infer<typeof serviceResponseSchema>;

export const renewalRuleSchema = z.object({
  id: z.number().int().nullish(),
  position: z.number().int().nullish(),
  first_use: z.boolean().nullish(),
  reset_usage: z.boolean().nullish(),
  seconds: z.number().int().nullish(),
  usage_bytes: z.number().int().nullish(),
});

export const subscriptionResponseSchema = z.object({
  id: z.number().int(),
  username: z.string(),
  access_key: z.string(),
  subscription_link: z.string(),
  enabled: z.boolean(),
  activated: z.boolean(),
  total_usage: z.number().int(),
  reset_usage: z.number().int().nullish(),
  limit_usage: z.number().int(),
  limit_expire: z.number().int(),
  expired_at: z.string().nullish(),
  on_hold_since: z.string().nullish(),
  on_hold_timeout_days: z.number().int().nullish(),
  expiry_grace_days: z.number().int().nullish(),
  limited_grace_days: z.number().int().nullish(),
  services: z.array(z.number().int()).nullish(),
  renewals: z.array(renewalRuleSchema).nullish(),
  note: z.string().nullish(),
  telegram_id: z.string().nullish(),
  owner_id: z.number().int().nullish(),
  owner_username: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type SolidLayerSubscription = z.infer<typeof subscriptionResponseSchema>;

export const createSubscriptionRequestSchema = z.object({
  username: z.string().min(1),
  services: z.array(z.number().int()).optional(),
  limit_usage: z.number().int().min(0).optional(),
  limit_expire: z.number().int().min(0).optional(),
  on_hold_timeout_days: z.number().int().min(1).max(365).optional(),
  expiry_grace_days: z.number().int().min(0).max(365).optional(),
  limited_grace_days: z.number().int().min(0).max(365).optional(),
  note: z.string().optional(),
  telegram_id: z.string().optional(),
  access_key: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  owner_id: z.number().int().optional(),
});
export type SolidLayerCreateSubscriptionInput = z.infer<typeof createSubscriptionRequestSchema>;

export const bulkUpdateSubscriptionsRequestSchema = z.object({
  usernames: z.array(z.string().min(1)).min(1).max(10),
  enabled: z.boolean().optional(),
  limit_usage: z.number().int().min(0).optional(),
  limit_expire: z.number().int().min(0).optional(),
  services: z.array(z.number().int()).optional(),
  on_hold_timeout_days: z.number().int().min(1).max(365).optional(),
  expiry_grace_days: z.number().int().min(0).max(365).optional(),
  limited_grace_days: z.number().int().min(0).max(365).optional(),
  note: z.string().optional(),
  telegram_id: z.string().optional(),
});
export type SolidLayerBulkUpdateInput = z.infer<typeof bulkUpdateSubscriptionsRequestSchema>;

export const bulkSubscriptionsRequestSchema = z.object({
  usernames: z.array(z.string().min(1)).min(1).max(10),
});

export const subscriptionLinksResponseSchema = z.object({
  username: z.string(),
  links: z.array(
    z.object({
      label: z.string(),
      link: z.string(),
      link_name: z.string(),
    }),
  ),
});

export function paginatedResponseSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    limit: z.number().int(),
    page: z.number().int(),
    total: z.number().int(),
  });
}

export const messageResponseSchema = z.object({
  message: z.string(),
});

export const validationErrorResponseSchema = z.object({
  message: z.string(),
  errors: z
    .array(
      z.object({
        field: z.string().optional(),
        message: z.string(),
        tag: z.string().optional(),
        value: z.string().optional(),
      }),
    )
    .optional(),
});
