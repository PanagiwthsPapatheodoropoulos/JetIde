const SENSITIVE: RegExp[] = [
  /(^|[\\/])\.env(\.[^\\/]*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ovpn)$/i,
  /(^|[\\/])id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|[\\/])(\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials(\.json)?|secrets?\.[a-z]+)$/i,
  /[\\/]\.aws[\\/]credentials$/i,
];
const SAFE = /\.(example|sample|template)$/i;
export const isSensitivePath = (p?: string | null): boolean => !!p && !SAFE.test(p) && SENSITIVE.some((re) => re.test(p));
