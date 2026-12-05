import { z } from 'zod';

/**
 * Zod schemas strictly aligned with docs/pasargad.openapi.json (PasarGuard v5.6.0).
 */

export const pasargadProviderConfigSchema = z.object({
  group_ids: z.array(z.number().int().positive()).min(1).default([1]),
  initial_status: z.enum(['active', 'on_hold']).default('active'),
  data_limit_reset_strategy: z
    .enum(['no_reset', 'day', 'week', 'month', 'year'])
    .default('no_reset'),
  hwid_limit: z.number().int().min(0).nullish(),
  allowCustomUsername: z.boolean().default(true),
});
export type PasarGuardProviderConfig = z.infer<typeof pasargadProviderConfigSchema>;

export const pasargadUserStatusSchema = z.enum([
  'active',
  'disabled',
  'limited',
  'expired',
  'on_hold',
]);

export const pasargadAdminDetailsSchema = z.object({
  id: z.number().int(),
  username: z.string(),
  status: z.string(),
  total_users: z.number().int().default(0),
  used_traffic: z.number().int().default(0),
  data_limit: z.number().int().nullish(),
  is_disabled: z.boolean().default(false),
  is_limited: z.boolean().default(false),
});
export type PasarGuardAdminDetails = z.infer<typeof pasargadAdminDetailsSchema>;

export const pasargadGroupsSimpleSchema = z.object({
  groups: z.array(
    z.object({
      id: z.number().int(),
      name: z.string(),
    }),
  ),
  total: z.number().int(),
});

export const pasargadUserResponseSchema = z.object({
  id: z.number().int(),
  username: z.string(),
  status: pasargadUserStatusSchema,
  used_traffic: z.number().int().default(0),
  lifetime_used_traffic: z.number().int().nullish(),
  data_limit: z.number().int().nullish(),
  data_limit_reset_strategy: z.string().nullish(),
  expire: z.union([z.string(), z.number().int()]).nullish(),
  on_hold_expire_duration: z.number().int().nullish(),
  on_hold_timeout: z.union([z.string(), z.number().int()]).nullish(),
  group_ids: z.array(z.number().int()).nullish(),
  note: z.string().nullish(),
  subscription_url: z.string().default(''),
  created_at: z.string().nullish(),
  online_at: z.string().nullish(),
});
export type PasarGuardUserResponse = z.infer<typeof pasargadUserResponseSchema>;

export const pasargadUsersListResponseSchema = z.object({
  users: z.array(pasargadUserResponseSchema),
  total: z.number().int(),
});

export const pasargadUserCreateRequestSchema = z.object({
  username: z
    .string()
    .min(3)
    .max(128)
    .regex(/^[a-zA-Z0-9-_@.]+$/),
  status: z.enum(['active', 'on_hold']).optional(),
  expire: z.number().int().min(0).optional(),
  data_limit: z.number().int().min(0).optional(),
  data_limit_reset_strategy: z
    .enum(['no_reset', 'day', 'week', 'month', 'year'])
    .optional(),
  note: z.string().max(500).optional(),
  on_hold_expire_duration: z.number().int().min(1).optional(),
  group_ids: z.array(z.number().int().positive()).min(1),
  hwid_limit: z.number().int().min(0).optional(),
});
export type PasarGuardUserCreateInput = z.infer<typeof pasargadUserCreateRequestSchema>;

export const pasargadUserModifyRequestSchema = z.object({
  status: z.enum(['active', 'disabled', 'on_hold']).optional(),
  expire: z.number().int().min(0).optional(),
  data_limit: z.number().int().min(0).optional(),
  data_limit_reset_strategy: z
    .enum(['no_reset', 'day', 'week', 'month', 'year'])
    .optional(),
  note: z.string().max(500).optional(),
  on_hold_expire_duration: z.number().int().min(1).optional(),
  group_ids: z.array(z.number().int().positive()).min(1).optional(),
  hwid_limit: z.number().int().min(0).optional(),
});
export type PasarGuardUserModifyInput = z.infer<typeof pasargadUserModifyRequestSchema>;

export const pasargadErrorSchema = z.object({
  detail: z.unknown(),
});
