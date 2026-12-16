export const IDENTITY_LEASE_MS = 420_000;
export const IDENTITY_LEASE_MARGIN_MS = 30_000;

export function resolveIdentityLeaseMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const positive = (key: string, fallback: number): number => {
    const raw = env[key] ?? String(fallback);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1)
      throw new Error(`${key} must be a positive integer in milliseconds`);
    return value;
  };
  const leaseMs = positive('IDENTITY_OPERATION_LEASE_MS', IDENTITY_LEASE_MS);
  const keycloakTransactionTimeoutMs = positive(
    'KEYCLOAK_TRANSACTION_TIMEOUT_MS',
    300_000,
  );
  const clientTimeoutMs = positive('KEYCLOAK_TIMEOUT_MS', 3000);
  // The lease must outlast Keycloak's quarkus.transaction-manager.default-transaction-timeout, client timeout, and margin.
  if (
    leaseMs <=
    keycloakTransactionTimeoutMs + clientTimeoutMs + IDENTITY_LEASE_MARGIN_MS
  )
    throw new Error(
      'IDENTITY_OPERATION_LEASE_MS must exceed KEYCLOAK_TRANSACTION_TIMEOUT_MS + KEYCLOAK_TIMEOUT_MS + 30000 ms',
    );
  return leaseMs;
}
