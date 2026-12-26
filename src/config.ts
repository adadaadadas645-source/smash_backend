import 'dotenv/config';
import { z } from 'zod';

/**
 * Every setting the server reads, checked once at start. A missing or malformed value stops the
 * server with a clear message instead of failing on the first request that needs it.
 */
const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const int = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : Number.parseInt(v, 10)))
    .pipe(z.number().int());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: int(4000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).optional(),

  /** Service account JSON (one line), the same variable the Avenia server uses. */
  FIREBASE_SERVICE_ACCOUNT_KEY: z.string().optional(),
  FIREBASE_PROJECT_ID: z.string().optional(),
  /** Prefix for every collection, so this game's data never mixes with another app in the same project. */
  COLLECTION_PREFIX: z.string().default('kingdom_'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_TTL_DAYS: int(30),
  /** Mixed into the stored hash of each device secret. */
  DEVICE_SECRET_PEPPER: z.string().min(16, 'DEVICE_SECRET_PEPPER must be at least 16 characters'),

  /** Long random value for the /admin endpoints (x-admin-key header). Empty: admin endpoints are off. */
  ADMIN_API_KEY: z.string().optional(),

  /** Apple push (APNs): the .p8 key's text (newlines may be written \\n), its Key ID, the team. Empty: no pushes. */
  APNS_KEY: z.string().optional(),
  APNS_KEY_ID: z.string().optional(),
  APNS_TEAM_ID: z.string().default('WYH4TRKC63'),
  APNS_TOPIC: z.string().default('com.puzzle.royalsmash'),
  /** Smash Festival's iPhone app (the same .p8 key works for every app of the team). */
  SMASH_FESTIVAL_APNS_TOPIC: z.string().default('com.blocks.boom'),

  ANDROID_PACKAGE_NAME: z.string().default('com.puzzle.blockescape'),
  /** Service account allowed to call the Google Play Developer API. Falls back to the Firebase one. */
  GOOGLE_PLAY_SERVICE_ACCOUNT_KEY: z.string().optional(),
  /** Play Console -> Monetization setup -> Licensing: the Base64 RSA public key of the app. */
  GOOGLE_PLAY_LICENSE_KEY: z.string().optional(),
  /** Test purchases (license testers, closed test) are granted when true. */
  ALLOW_TEST_PURCHASES: bool(true),

  IOS_BUNDLE_ID: z.string().default('com.puzzle.royalsmash'),
  /** App Store Connect -> Users and Access -> Integrations -> In-App Purchase: the key's id, the team's issuer id and the .p8 file's text (newlines as \n). */
  APPLE_IAP_KEY_ID: z.string().optional(),
  APPLE_IAP_ISSUER_ID: z.string().optional(),
  APPLE_IAP_PRIVATE_KEY: z.string().optional(),
  /** Sandbox purchases (TestFlight, sandbox testers) are granted when true. Falls back to ALLOW_TEST_PURCHASES. */
  ALLOW_SANDBOX_PURCHASES: z.string().optional(),

  LEADERBOARD_MAX_LEVEL: int(5000),
  LEADERBOARD_TOP_LIMIT: int(1000),
  LEADERBOARD_CACHE_SECONDS: int(30),

  /** Every API request is also written to Firestore (kingdom_logs), buffered, off the request path. */
  LOG_REQUESTS_TO_DB: bool(true),
  /** Days a log row is kept (Firestore TTL policy on expireAt). */
  LOG_RETENTION_DAYS: int(30),

  /**
   * Old chat messages (one-to-one and team) deleted by messageCleanupService: older than
   * MESSAGE_RETENTION_DAYS, always keeping each conversation's newest MESSAGE_KEEP_LAST and every
   * join request still waiting. Runs by itself every MESSAGE_CLEANUP_EVERY_HOURS (and on
   * POST /admin/cleanup/messages); MESSAGE_CLEANUP_ENABLED=false stops the automatic runs.
   */
  MESSAGE_CLEANUP_ENABLED: bool(true),
  MESSAGE_RETENTION_DAYS: int(30),
  MESSAGE_KEEP_LAST: int(20),
  MESSAGE_CLEANUP_EVERY_HOURS: int(24),

  /**
   * Which ad network the game uses, per platform, when kingdom_config/ads says nothing:
   * "levelplay" (Unity LevelPlay's mediation, as before) or "admob" (Google AdMob alone).
   * The Firestore documents win (kingdom_config/ads_android, ads_ios); they are changed without a
   * deploy (PUT /admin/config/ads/:platform).
   */
  ADS_PROVIDER_ANDROID: z.enum(['levelplay', 'admob']).default('levelplay'),
  /** iOS: "levelplay" only for now (no AdMob ad units for the iOS app). */
  ADS_PROVIDER_IOS: z.enum(['levelplay', 'admob']).default('levelplay'),

  /**
   * Sale mails (services/saleMail.ts): every purchase of both games to MAIL_TO. Gmail: SMTP_USER the Gmail address,
   * SMTP_PASS an App Password (Google account > Security > App passwords). Or RESEND_API_KEY. Neither: no mail.
   */
  MAIL_TO: z.string().default('iammustafakucukkoc@gmail.com'),
  MAIL_FROM: z.string().optional(),
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: int(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  /** Test (sandbox, license tester) purchases mailed too, marked TEST. */
  MAIL_TEST_SALES: bool(true),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // The logger is not up yet; this is the one place that writes to stderr directly.
  // eslint-disable-next-line no-console
  console.error('Invalid environment:', JSON.stringify(parsed.error.flatten().fieldErrors, null, 2));
  process.exit(1);
}

const env = parsed.data;

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isRender: process.env.RENDER === 'true',
  port: env.PORT,
  logLevel: env.LOG_LEVEL ?? (env.NODE_ENV === 'production' ? 'info' : 'debug'),
  version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) || process.env.npm_package_version || 'dev',

  mail: {
    to: env.MAIL_TO,
    from: env.MAIL_FROM,
    smtp: { host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, pass: env.SMTP_PASS },
    resendKey: env.RESEND_API_KEY,
    testSales: env.MAIL_TEST_SALES,
  },

  firebase: {
    serviceAccountKey: env.FIREBASE_SERVICE_ACCOUNT_KEY,
    projectId: env.FIREBASE_PROJECT_ID,
  },
  collections: {
    players: `${env.COLLECTION_PREFIX}players`,
    leaderboard: `${env.COLLECTION_PREFIX}leaderboard`,
    purchases: `${env.COLLECTION_PREFIX}purchases`,
    /** The App Store's purchases, apart from Google Play's. */
    purchasesIos: `${env.COLLECTION_PREFIX}purchases_ios`,
    logs: `${env.COLLECTION_PREFIX}logs`,
    usernames: `${env.COLLECTION_PREFIX}usernames`,
    saves: `${env.COLLECTION_PREFIX}saves`,
    invites: `${env.COLLECTION_PREFIX}invites`,
    referrals: `${env.COLLECTION_PREFIX}referrals`,
    /** Teams (teamService): the team, its members, its chat (a subcollection "messages"). */
    teams: `${env.COLLECTION_PREFIX}teams`,
    teamMembers: `${env.COLLECTION_PREFIX}team_members`,
    /** Lives sent by teammates, waiting for the player to take them. */
    lifeInbox: `${env.COLLECTION_PREFIX}life_inbox`,
    /** The weekly race: one row per player per week ({week}_{playerId}). */
    weekly: `${env.COLLECTION_PREFIX}weekly`,
    /** A weekly race's prize taken: {week}_{playerId} (one each, never twice). */
    weeklyPrizes: `${env.COLLECTION_PREFIX}weekly_prizes`,
    /** Friends and friend requests, one doc per player. */
    friends: `${env.COLLECTION_PREFIX}friends`,
    /** Chat messages players reported. */
    reports: `${env.COLLECTION_PREFIX}reports`,
    /** Players a player blocked: {owner}__{other} { owner, other, at }. */
    blocks: `${env.COLLECTION_PREFIX}blocks`,
    /** Settings the game reads at launch and that are changed without a release: ads (the ad network). */
    appConfig: `${env.COLLECTION_PREFIX}config`,
  },
  ads: {
    android: env.ADS_PROVIDER_ANDROID,
    ios: env.ADS_PROVIDER_IOS,
  },

  jwt: {
    secret: env.JWT_SECRET,
    ttlDays: env.JWT_TTL_DAYS,
    issuer: 'kingdom-backend',
    audience: 'kingdom-smash',
  },
  deviceSecretPepper: env.DEVICE_SECRET_PEPPER,
  adminApiKey: env.ADMIN_API_KEY || null,
  apns: env.APNS_KEY && env.APNS_KEY_ID ? { key: env.APNS_KEY.replace(/\\n/g, '\n'), keyId: env.APNS_KEY_ID, teamId: env.APNS_TEAM_ID, topic: env.APNS_TOPIC } : null,
  smashFestivalApnsTopic: env.SMASH_FESTIVAL_APNS_TOPIC,

  play: {
    packageName: env.ANDROID_PACKAGE_NAME,
    serviceAccountKey: env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY || env.FIREBASE_SERVICE_ACCOUNT_KEY,
    licenseKey: env.GOOGLE_PLAY_LICENSE_KEY || null,
    allowTestPurchases: env.ALLOW_TEST_PURCHASES,
  },

  apple: {
    bundleId: env.IOS_BUNDLE_ID,
    keyId: env.APPLE_IAP_KEY_ID || null,
    issuerId: env.APPLE_IAP_ISSUER_ID || null,
    privateKey: env.APPLE_IAP_PRIVATE_KEY ? env.APPLE_IAP_PRIVATE_KEY.replace(/\\n/g, '\n') : null,
    allowSandboxPurchases:
      env.ALLOW_SANDBOX_PURCHASES === undefined || env.ALLOW_SANDBOX_PURCHASES === ''
        ? env.ALLOW_TEST_PURCHASES
        : ['1', 'true', 'yes', 'on'].includes(env.ALLOW_SANDBOX_PURCHASES.toLowerCase()),
  },

  leaderboard: {
    maxLevel: env.LEADERBOARD_MAX_LEVEL,
    topLimit: Math.min(1000, Math.max(10, env.LEADERBOARD_TOP_LIMIT)),
    cacheMs: Math.max(5, env.LEADERBOARD_CACHE_SECONDS) * 1000,
  },

  logs: {
    toDb: env.LOG_REQUESTS_TO_DB,
    retentionDays: Math.max(1, env.LOG_RETENTION_DAYS),
  },

  messageCleanup: {
    enabled: env.MESSAGE_CLEANUP_ENABLED,
    // Never fewer than 7 days, never fewer than 10 kept: a wrong setting cannot empty the chats.
    retentionDays: Math.max(7, env.MESSAGE_RETENTION_DAYS),
    keepLast: Math.max(10, env.MESSAGE_KEEP_LAST),
    everyMs: Math.max(1, env.MESSAGE_CLEANUP_EVERY_HOURS) * 3_600_000,
  },
};

export type Config = typeof config;
