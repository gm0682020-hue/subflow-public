import { z } from 'zod';

export const httpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export const customHttpAuthModeSchema = z.enum([
  'bearer',
  'header',
  'query',
  'basic',
  'cookie_login',
  'token_login',
  'none',
]);

export const customHttpEndpointSpecSchema = z.object({
  method: httpMethodSchema.default('GET'),
  path: z.string().trim().min(1).max(300),
  queryParams: z.record(z.string().max(64), z.string().max(200)).optional(),
  bodyTemplate: z.unknown().optional(),
  headers: z.record(z.string().max(64), z.string().max(500)).optional(),
  responseDataPath: z.string().trim().max(120).optional(),
});

export const customHttpEndpointsMapSchema = z
  .object({
    health: customHttpEndpointSpecSchema.optional(),
    create: customHttpEndpointSpecSchema.optional(),
    get: customHttpEndpointSpecSchema.optional(),
    renew: customHttpEndpointSpecSchema.optional(),
    enable: customHttpEndpointSpecSchema.optional(),
    disable: customHttpEndpointSpecSchema.optional(),
    resetUsage: customHttpEndpointSpecSchema.optional(),
    updateLimits: customHttpEndpointSpecSchema.optional(),
    revokeLink: customHttpEndpointSpecSchema.optional(),
    listOptions: customHttpEndpointSpecSchema.optional(),
  })
  .default({});

export const customHttpExtractorsSchema = z
  .object({
    dataPath: z.string().trim().max(120).optional().default(''),
    idPath: z.string().trim().max(120).optional().default('id'),
    usernamePath: z.string().trim().max(120).optional().default('username'),
    subscriptionUrlPath: z.string().trim().max(120).optional().default('subscription_url'),
    statusPath: z.string().trim().max(120).optional().default('status'),
    enabledPath: z.string().trim().max(120).optional().default('enabled'),
    usedBytesPath: z.string().trim().max(120).optional().default('used_traffic'),
    totalBytesPath: z.string().trim().max(120).optional().default('data_limit'),
    expiresAtPath: z.string().trim().max(120).optional().default('expire'),
    optionsListPath: z.string().trim().max(120).optional().default('items'),
    optionIdPath: z.string().trim().max(120).optional().default('id'),
    optionNamePath: z.string().trim().max(120).optional().default('name'),
  })
  .default({});

export const customHttpLoginSpecSchema = z
  .object({
    path: z.string().trim().min(1).max(200).optional().default('/login'),
    usernameField: z.string().trim().min(1).max(64).optional().default('username'),
    passwordField: z.string().trim().min(1).max(64).optional().default('password'),
    tokenPath: z.string().trim().max(120).optional().default('token'),
  })
  .default({});

export const customHttpConfigSchema = z
  .object({
    authMode: customHttpAuthModeSchema.default('bearer'),
    authHeaderName: z.string().trim().max(64).optional().default('X-API-Key'),
    authQueryParam: z.string().trim().max(64).optional().default('api_key'),
    login: customHttpLoginSpecSchema.optional(),
    endpoints: customHttpEndpointsMapSchema.optional().default({}),
    extractors: customHttpExtractorsSchema.optional().default({}),
    subscriptionUrlTemplate: z.string().trim().max(300).optional().default(''),
    timeoutMs: z.number().int().min(1000).max(60000).optional(),
  })
  .default({});

export type CustomHttpAuthMode = z.infer<typeof customHttpAuthModeSchema>;
export type CustomHttpEndpointSpec = z.infer<typeof customHttpEndpointSpecSchema>;
export type CustomHttpConfig = z.infer<typeof customHttpConfigSchema>;
export type CustomHttpExtractors = z.infer<typeof customHttpExtractorsSchema>;

export const executePanelEndpointSchema = z.object({
  method: httpMethodSchema.default('GET'),
  path: z.string().trim().min(1).max(400),
  query: z.record(z.string().max(64), z.union([z.string(), z.number(), z.boolean()])).optional(),
  headers: z.record(z.string().max(64), z.string().max(500)).optional(),
  body: z.unknown().optional(),
});

export type ExecutePanelEndpointInput = z.infer<typeof executePanelEndpointSchema>;
