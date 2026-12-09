import path from 'node:path';
import { z } from 'zod';

const EnvSchema = z.object({
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3141),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGIN: z.string().default('http://127.0.0.1:5173,http://localhost:5173'),
  DATABASE_PATH: z.string().trim().min(1).default('./data/modelpilot.db'),
  KEYSTORE_PATH: z.string().trim().min(1).default('./data/keystore.json'),
  ALLOW_PRIVATE_NETWORK_DEFAULT: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .default('false'),
});

export interface ServerConfig {
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  corsOrigins: string[];
  databasePath: string;
  keystorePath: string;
  allowPrivateNetworkDefault: boolean;
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = EnvSchema.parse(env);

  const resolveLocalPath = (target: string): string => {
    if (target === ':memory:') return target;
    return path.isAbsolute(target) ? target : path.resolve(process.cwd(), target);
  };

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    corsOrigins: parsed.CORS_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    databasePath: resolveLocalPath(parsed.DATABASE_PATH),
    keystorePath: resolveLocalPath(parsed.KEYSTORE_PATH),
    allowPrivateNetworkDefault:
      parsed.ALLOW_PRIVATE_NETWORK_DEFAULT === 'true' ||
      parsed.ALLOW_PRIVATE_NETWORK_DEFAULT === '1',
  };
}
