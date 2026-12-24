/**
 * Chrome MV3 host access for custom mempool origins.
 * Curated public hosts stay in manifest host_permissions.
 */
import { originPatternForUrl } from './mempoolApiBase';
import { MAINNET_APIS, TESTNET_APIS } from '../constants/mempoolPublicHosts';

const CURATED_ORIGINS = new Set(
  [...MAINNET_APIS, ...TESTNET_APIS]
    .map(url => originPatternForUrl(url))
    .filter((v): v is string => !!v),
);

export function isCuratedMempoolOrigin(url: string): boolean {
  const origin = originPatternForUrl(url);
  return !!origin && CURATED_ORIGINS.has(origin);
}

export async function ensureMempoolHostPermission(url: string): Promise<boolean> {
  const origin = originPatternForUrl(url);
  if (!origin) {
    return false;
  }
  if (CURATED_ORIGINS.has(origin)) {
    return true;
  }
  const chromeApi = (
    globalThis as {
      chrome?: {
        permissions?: {
          contains?: (
            perm: { origins: string[] },
            cb: (granted: boolean) => void,
          ) => void;
          request?: (
            perm: { origins: string[] },
            cb: (granted: boolean) => void,
          ) => void;
        };
      };
    }
  ).chrome;
  if (!chromeApi?.permissions?.request) {
    return true;
  }
  const already = await new Promise<boolean>(resolve => {
    chromeApi.permissions!.contains!({ origins: [origin] }, granted =>
      resolve(!!granted),
    );
  });
  if (already) {
    return true;
  }
  return new Promise<boolean>(resolve => {
    chromeApi.permissions!.request!({ origins: [origin] }, granted =>
      resolve(!!granted),
    );
  });
}
