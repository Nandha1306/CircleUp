/** Bound Groups/Identity fan-out while refusing a snapshot if any owner check fails. */
export async function checkLocationOwners<T>(
  owners: readonly string[],
  check: (owner: string) => Promise<T>,
): Promise<Map<string, T>> {
  const checked = new Map<string, T>();

  // Leave RPC/database capacity for other requests instead of an unbounded fan-out.
  for (let offset = 0; offset < owners.length; offset += 8) {
    const batch = await Promise.all(
      owners.slice(offset, offset + 8).map(async owner => [owner, await check(owner)] as const),
    );

    for (const [owner, result] of batch) checked.set(owner, result);
  }

  return checked;
}
