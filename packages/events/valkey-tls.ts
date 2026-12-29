import { readFileSync } from 'node:fs';
import type { ConnectionOptions } from 'node:tls';

export interface ValkeyTlsFiles {
  caFile?: string;
  certFile?: string;
  keyFile?: string;
}

/** Keep server verification enabled and require a complete client identity when configured. */
export function valkeyTlsOptions(
  protocol: string,
  hostname: string,
  files: ValkeyTlsFiles,
): ConnectionOptions | undefined {
  const hasCertificate = Boolean(files.certFile);
  const hasPrivateKey = Boolean(files.keyFile);

  if (hasCertificate !== hasPrivateKey) {
    throw new Error('Valkey client certificate and key must be configured together');
  }

  if (protocol !== 'rediss:') {
    if (hasCertificate || hasPrivateKey) {
      throw new Error('Valkey client certificates require a TLS connection');
    }

    return undefined;
  }

  return {
    servername: hostname,
    rejectUnauthorized: true,
    ...(files.caFile ? { ca: readFileSync(files.caFile) } : {}),
    ...(files.certFile && files.keyFile
      ? { cert: readFileSync(files.certFile), key: readFileSync(files.keyFile) }
      : {}),
  };
}
