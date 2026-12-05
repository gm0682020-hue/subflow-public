import { z } from 'zod';

export const sanaeiProviderConfigSchema = z.preprocess(
  (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const obj = { ...(raw as Record<string, unknown>) };
    if (obj.limit_ip === undefined && obj.limitIp !== undefined) {
      obj.limit_ip = obj.limitIp;
    }
    if (obj.limit_hwid === undefined && obj.hwid_limit !== undefined) {
      obj.limit_hwid = obj.hwid_limit;
    }
    return obj;
  },
  z.object({
    inbound_ids: z.array(z.number().int().positive()).default([]),
    initial_status: z.enum(['active', 'on_hold']).default('active'),
    flow: z.string().max(64).optional().default(''),
    limit_ip: z.number().int().min(0).default(0),
    limit_hwid: z.number().int().min(0).default(0),
    group: z.string().trim().max(64).optional().default(''),
    auto_reset_days: z.number().int().min(0).max(3650).default(0),
    allowCustomUsername: z.boolean().default(true),
    graceDays: z.number().int().min(0).max(90).default(0),
    graceGb: z.number().int().min(0).max(500).default(0),
  }),
);

export type SanaeiProviderConfig = z.infer<typeof sanaeiProviderConfigSchema>;

export const sanaeiEnvelopeSchema = z.object({
  success: z.boolean().optional().default(false),
  msg: z.string().optional().default(''),
  obj: z.unknown().optional(),
});

export const sanaeiInboundSchema = z.object({
  id: z.number().int(),
  enable: z.boolean().optional().default(true),
  remark: z.string().optional().default(''),
  tag: z.string().optional().default(''),
  port: z.number().int().optional().default(0),
  protocol: z.string().optional().default('vless'),
  up: z.number().optional().default(0),
  down: z.number().optional().default(0),
  total: z.number().optional().default(0),
  expiryTime: z.number().optional().default(0),
});

export type SanaeiInbound = z.infer<typeof sanaeiInboundSchema>;

export const sanaeiInboundOptionSchema = z.object({
  id: z.number().int(),
  enable: z.boolean().optional().default(true),
  remark: z.string().optional().default(''),
  tag: z.string().optional().default(''),
  port: z.number().int().optional().default(0),
  protocol: z.string().optional().default('vless'),
  tlsFlowCapable: z.boolean().optional().default(false),
  ssMethod: z.string().optional().default(''),
});

export type SanaeiInboundOption = z.infer<typeof sanaeiInboundOptionSchema>;

export const sanaeiPanelSettingsSchema = z
  .object({
    webBasePath: z.string().optional().default('/'),
    subEnable: z.boolean().optional().default(true),
    subListen: z.string().optional().default(''),
    subPort: z.number().int().optional().default(2096),
    subPath: z.string().optional().default('/sub/'),
    subDomain: z.string().optional().default(''),
    subURI: z.string().optional().default(''),
    subCertFile: z.string().optional().default(''),
    subKeyFile: z.string().optional().default(''),
    subJsonEnable: z.boolean().optional().default(false),
    subClashEnable: z.boolean().optional().default(false),
  })
  .passthrough();

export type SanaeiPanelSettings = z.infer<typeof sanaeiPanelSettingsSchema>;

export const sanaeiClientRecordSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  uuid: z.string().optional(),
  email: z.string(),
  subId: z.string().optional().default(''),
  enable: z.boolean().optional().default(true),
  totalGB: z.number().optional().default(0),
  expiryTime: z.number().optional().default(0),
  limitIp: z.number().optional().default(0),
  limitHwid: z.number().optional().default(0),
  reset: z.number().optional().default(0),
  group: z.string().optional().default(''),
  flow: z.string().optional().default(''),
  comment: z.string().optional().default(''),
  tgId: z.union([z.number(), z.string()]).optional(),
});

export type SanaeiClientRecord = z.infer<typeof sanaeiClientRecordSchema>;

export const sanaeiClientTrafficSchema = z.object({
  id: z.number().optional(),
  inboundId: z.number().optional(),
  enable: z.boolean().optional().default(true),
  email: z.string(),
  up: z.number().optional().default(0),
  down: z.number().optional().default(0),
  total: z.number().optional().default(0),
  expiryTime: z.number().optional().default(0),
  subId: z.string().optional().default(''),
  uuid: z.string().optional(),
  lastOnline: z.number().optional(),
});

export type SanaeiClientTraffic = z.infer<typeof sanaeiClientTrafficSchema>;

export const sanaeiClientDetailSchema = z.object({
  client: sanaeiClientRecordSchema,
  inboundIds: z.array(z.number()).optional().default([]),
  usedTraffic: z.number().optional(),
});

export type SanaeiClientDetail = z.infer<typeof sanaeiClientDetailSchema>;

export const sanaeiHwidDeviceSchema = z
  .object({
    id: z.union([z.number(), z.string()]).optional(),
    hwid: z.string().optional(),
    fingerprint: z.string().optional(),
    device: z.string().optional(),
    name: z.string().optional(),
    userAgent: z.string().optional(),
    blocked: z.boolean().optional().default(false),
    createdAt: z.number().optional(),
    lastSeenAt: z.number().optional(),
    updatedAt: z.number().optional(),
  })
  .passthrough();

export type SanaeiHwidDevice = z.infer<typeof sanaeiHwidDeviceSchema>;

export const sanaeiClientUsageHistorySchema = z
  .object({
    email: z.string().optional().default(''),
    currentUp: z.number().optional().default(0),
    currentDown: z.number().optional().default(0),
    lifetimeUp: z.number().optional().default(0),
    lifetimeDown: z.number().optional().default(0),
    windows: z.array(z.record(z.unknown())).optional().default([]),
    changes: z.array(z.record(z.unknown())).optional().default([]),
    nodes: z.array(z.record(z.unknown())).optional().default([]),
  })
  .passthrough();

export type SanaeiClientUsageHistory = z.infer<typeof sanaeiClientUsageHistorySchema>;

export const sanaeiServerStatusSchema = z.object({
  cpu: z.number().optional().nullable(),
  cpuCores: z.number().optional().nullable(),
  logicalPro: z.number().optional().nullable(),
  uptime: z.number().optional().nullable(),
  panelVersion: z.string().optional().nullable(),
  mem: z
    .object({
      current: z.number().optional().default(0),
      total: z.number().optional().default(0),
    })
    .optional()
    .nullable(),
  disk: z
    .object({
      current: z.number().optional().default(0),
      total: z.number().optional().default(0),
    })
    .optional()
    .nullable(),
  xray: z
    .object({
      state: z.string().optional().nullable(),
      version: z.string().optional().nullable(),
    })
    .optional()
    .nullable(),
});

export type SanaeiServerStatus = z.infer<typeof sanaeiServerStatusSchema>;

export const sanaeiPagedClientsSchema = z.object({
  total: z.number().optional().default(0),
  filtered: z.number().optional().default(0),
  summary: z
    .object({
      active: z.number().optional().default(0),
      deactiveCount: z.number().optional().default(0),
      depletedCount: z.number().optional().default(0),
      expiringCount: z.number().optional().default(0),
      onlineCount: z.number().optional().default(0),
      total: z.number().optional().default(0),
    })
    .optional(),
});

export type SanaeiPagedClients = z.infer<typeof sanaeiPagedClientsSchema>;
